/**
 * Query & DDL Execution History Logger (Feature 34)
 * Appends execution events to logs/history.log asynchronously.
 * Fully non-blocking, queued, and error-tolerant.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { HistoryLogEntry } from '@shared/types/database';
import { rotateLog, MAX_LOG_BYTES } from './log-file';
import { maskPasswords } from '../../../shared/sql/mask-passwords';

export { maskPasswords };

export interface HistoryLoggerOptions {
  logDirectory?: string;
  logFileName?: string;
  customPath?: string;
  /** Size at which the file is rotated */
  maxBytes?: number;
}

/** Earlier builds wrote the history under another name */
function keepEarlierHistory(directory: string, logFilePath: string): void {
  for (const suffix of ['', '.1', '.2']) {
    const earlier = path.join(directory, `LogHistory.txt${suffix}`);
    try {
      if (fs.existsSync(earlier) && !fs.existsSync(logFilePath + suffix)) fs.renameSync(earlier, logFilePath + suffix);
    } catch {
      // the old entries stay where they are
    }
  }
}

export class HistoryLogger {
  private static instance: HistoryLogger | null = null;
  private readonly logDirectory: string;
  private readonly logFilePath: string;
  private readonly maxBytes: number;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(optionsOrCustomPath?: HistoryLoggerOptions | string) {
    if (!HistoryLogger.instance) {
      HistoryLogger.instance = this;
    }
    this.maxBytes =
      (typeof optionsOrCustomPath === 'object' && optionsOrCustomPath.maxBytes) || MAX_LOG_BYTES;
    if (typeof optionsOrCustomPath === 'string') {
      this.logFilePath = path.resolve(optionsOrCustomPath);
      this.logDirectory = path.dirname(this.logFilePath);
    } else {
      const opts = optionsOrCustomPath || {};
      if (opts.customPath) {
        this.logFilePath = path.resolve(opts.customPath);
        this.logDirectory = path.dirname(this.logFilePath);
      } else {
        this.logDirectory = opts.logDirectory || path.resolve(process.cwd(), 'logs');
        this.logFilePath = path.join(this.logDirectory, opts.logFileName || 'history.log');
        if (!opts.logFileName) keepEarlierHistory(this.logDirectory, this.logFilePath);
      }
    }
    this.ensureDirectoryExistsSync();
  }

  private ensureDirectoryExistsSync(): void {
    try {
      if (!fs.existsSync(this.logDirectory)) {
        fs.mkdirSync(this.logDirectory, { recursive: true });
      }
    } catch (err) {
      console.error('[HistoryLogger] Failed to create log directory:', err);
    }
  }

  public getLogDirectory(): string {
    return this.logDirectory;
  }

  public getLogPath(): string {
    return this.logFilePath;
  }

  public getLogFilePath(): string {
    return this.logFilePath;
  }

  public formatTimestamp(date: Date = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    const year = date.getFullYear();
    const month = pad(date.getMonth() + 1);
    const day = pad(date.getDate());
    const hours = pad(date.getHours());
    const minutes = pad(date.getMinutes());
    const seconds = pad(date.getSeconds());
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  }

  public formatEntry(entry: Partial<HistoryLogEntry> & { sessionOrProfile?: string }): string {
    const ts = entry.timestamp
      ? (entry.timestamp instanceof Date ? this.formatTimestamp(entry.timestamp) : String(entry.timestamp))
      : this.formatTimestamp(new Date());

    if (entry.action) {
      const status = entry.status === 'ERROR' ? 'FAILED' : (entry.status || 'SUCCESS');
      const action = entry.action;
      const db = entry.database || '';
      const env = entry.environment || 'development';
      const user = entry.user || 'operator';
      const rawDetails = entry.details || entry.sqlOrCommand || '';
      const details = maskPasswords(rawDetails).replace(/\r?\n\s*/g, ' ');
      return `[${ts}] [${status}] ACTION=${action} DB=${db} ENV=${env} USER=${user} DETAILS="${details}"\n`;
    }

    const session = entry.sessionOrProfile || entry.database || 'UNKNOWN_SESSION';
    const dialect = entry.dialect || 'unknown';
    const status = entry.status === 'FAILED' ? 'ERROR' : (entry.status || 'SUCCESS');
    const rawDuration = entry.durationMs ?? entry.executionTimeMs;
    const duration = Number.isFinite(rawDuration) ? Math.max(0, Math.round(rawDuration!)) : 0;
    const rawCommand = (entry.sqlOrCommand || entry.details || '').trim();
    const secrets: string[] = [];
    const command = maskPasswords(rawCommand, secrets).replace(/\r?\n\s*/g, ' ');

    let line = `[${ts}] [${session}] [${dialect}] [STATUS: ${status}] (Duration: ${duration}ms) ${command}`;
    if (status === 'ERROR' && (entry.errorMessage || entry.details)) {
      let errorMsg = maskPasswords(entry.errorMessage || entry.details || '');
      // Server errors can quote the statement from the middle, without the keyword before the secret
      for (const secret of secrets) if (secret) errorMsg = errorMsg.split(secret).join('***');
      errorMsg = errorMsg.replace(/\r?\n\s*/g, ' ');
      line += ` -- Error: ${errorMsg}`;
    }
    return line + '\n';
  }

  public async log(entry: Partial<HistoryLogEntry> & { sessionOrProfile?: string }): Promise<void> {
    const formattedLine = this.formatEntry(entry);

    this.writeQueue = this.writeQueue
      .then(async () => {
        this.ensureDirectoryExistsSync();
        rotateLog(this.logFilePath, this.maxBytes);
        await fs.promises.appendFile(this.logFilePath, formattedLine, 'utf8');
      })
      .catch((err) => {
        console.error('[HistoryLogger] Failed to append execution log:', err);
      });

    return this.writeQueue;
  }

  public append(entry: HistoryLogEntry): void {
    // Non-blocking fire and forget
    this.log(entry).catch((err) => {
      console.error('[HistoryLogger] append error:', err);
    });
  }

  public async logSuccess(
    sessionOrProfile: string,
    dialect: string,
    durationMs: number,
    sqlOrCommand: string
  ): Promise<void> {
    return this.log({
      sessionOrProfile,
      dialect,
      status: 'SUCCESS',
      durationMs,
      sqlOrCommand,
    });
  }

  public async logError(
    sessionOrProfile: string,
    dialect: string,
    durationMs: number,
    sqlOrCommand: string,
    error: string | Error
  ): Promise<void> {
    const errorMessage = typeof error === 'string' ? error : error.message;
    return this.log({
      sessionOrProfile,
      dialect,
      status: 'ERROR',
      durationMs,
      sqlOrCommand,
      errorMessage,
    });
  }

  public async readRecentLogs(limit: number = 100): Promise<string[]> {
    try {
      const lines = await this.readTail(this.logFilePath, limit);
      // Just after a rotation the older entries are in `.1`
      if (lines.length >= limit) return lines;
      return [...(await this.readTail(`${this.logFilePath}.1`, limit - lines.length)), ...lines];
    } catch {
      return [];
    }
  }

  /** The last `limit` lines, reading backwards from the end only as far as needed */
  private async readTail(filePath: string, limit: number): Promise<string[]> {
    if (limit <= 0 || !fs.existsSync(filePath)) return [];
    const handle = await fs.promises.open(filePath, 'r');
    try {
      let position = (await handle.stat()).size;
      const chunks: Buffer[] = [];
      let newlines = 0;
      // One newline more than lines wanted: the first line of the oldest chunk may be partial
      while (position > 0 && newlines <= limit) {
        const size = Math.min(64 * 1024, position);
        position -= size;
        const chunk = Buffer.alloc(size);
        await handle.read(chunk, 0, size, position);
        chunks.unshift(chunk);
        for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) newlines++;
      }
      // Decoded once, so a character split between two chunks stays whole
      const lines = Buffer.concat(chunks).toString('utf8').split('\n');
      if (position > 0) lines.shift();
      return lines.filter((l) => l.trim().length > 0).slice(-limit);
    } finally {
      await handle.close();
    }
  }

  public async clearLogs(): Promise<void> {
    this.writeQueue = this.writeQueue
      .then(async () => {
        await fs.promises.rm(`${this.logFilePath}.1`, { force: true });
        await fs.promises.rm(`${this.logFilePath}.2`, { force: true });
        if (fs.existsSync(this.logFilePath)) {
          await fs.promises.writeFile(this.logFilePath, '', 'utf8');
        }
      })
      .catch((err) => {
        console.error('[HistoryLogger] Failed to clear logs:', err);
      });
    return this.writeQueue;
  }

  public static getInstance(optionsOrCustomPath?: HistoryLoggerOptions | string): HistoryLogger {
    if (!HistoryLogger.instance) {
      HistoryLogger.instance = defaultLoggerInstance || new HistoryLogger(optionsOrCustomPath);
      defaultLoggerInstance = HistoryLogger.instance;
    }
    return HistoryLogger.instance;
  }

  public static resetInstance(): void {
    HistoryLogger.instance = null;
    defaultLoggerInstance = null;
  }
}

let defaultLoggerInstance: HistoryLogger | null = null;

export function getHistoryLogger(): HistoryLogger {
  return HistoryLogger.getInstance();
}
