import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { BaseAdapter } from './base-adapter';
import { RowBatcher, throwIfAborted, toRecord, uniqueColumnNames } from './stream-utils';
import type {
  ConnectionProfile,
  DatabaseDialect,
  QueryResult,
  ServerInfo,
  StreamBatchHandler,
  StreamQueryOptions,
} from '@shared/types/connection';

/**
 * INTEGER is 64-bit: statements read it as bigint (node:sqlite throws past 2^53 otherwise), and it
 * leaves the adapter as a number when a number holds it exactly, else as text
 */
const fromBigInt = (value: any): any =>
  typeof value !== 'bigint'
    ? value
    : value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER
      ? Number(value)
      : value.toString();

const fromBigIntRow = (row: any): any => {
  for (const key in row) row[key] = fromBigInt(row[key]);
  return row;
};

export class SQLiteAdapter extends BaseAdapter {
  public readonly dialect: DatabaseDialect = 'sqlite';
  private db: DatabaseSync | null = null;
  private resolvedPath: string = ':memory:';

  public async connect(profile: ConnectionProfile): Promise<void> {
    const rawPath = profile.filePath || profile.database;
    if (!rawPath || rawPath.trim() === '') {
      throw new Error('SQLite connection requires filePath or :memory:');
    }

    this.setStatus('CONNECTING');
    this.currentProfile = profile;

    if (rawPath === ':memory:') {
      this.resolvedPath = ':memory:';
    } else {
      this.resolvedPath = path.resolve(rawPath);
      this.validateFilePath(this.resolvedPath);

      const dir = path.dirname(this.resolvedPath);
      if (!profile.readOnly && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }

    try {
      // The file keeps its own journal mode. Switching it to WAL stays in the file, and a program that
      // shares it across a VM or network boundary (a Linux container) then cannot open it.
      this.db = new DatabaseSync(this.resolvedPath, { readOnly: profile.readOnly === true });

      this.db.exec('PRAGMA foreign_keys = ON;');
      this.db.exec('PRAGMA busy_timeout = 5000;');

      this.setStatus('CONNECTED');
    } catch (err: any) {
      this.setStatus('ERROR', err.message);
      this.emit('error', err);
      if (this.db) {
        try {
          this.db.close();
        } catch {}
        this.db = null;
      }
      throw err;
    }
  }

  private validateFilePath(filePath: string): void {
    const filename = path.basename(filePath);
    const winReserved = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
    if (winReserved.test(filename)) {
      throw new Error(`Reserved Windows device filename not permitted: ${filename}`);
    }

    const illegalChars = /[<>"|?*]/;
    if (illegalChars.test(filename)) {
      throw new Error(`Invalid characters in SQLite filename: ${filename}`);
    }
  }

  public async disconnect(): Promise<void> {
    this.stopKeepalive();
    if (this.db) {
      this.setStatus('DISCONNECTING');
      try {
        this.db.close();
      } catch {
        // Safe close
      }
      this.db = null;
    }
    this.setStatus('DISCONNECTED');
  }

  public async ping(): Promise<boolean> {
    if (!this.db) {
      throw new Error('SQLite database is not open');
    }
    try {
      this.db.prepare('SELECT 1;').all();
      return true;
    } catch (err: any) {
      this.setStatus('ERROR', err.message);
      this.emit('error', err);
      throw err;
    }
  }

  public async query<T = any>(sql: string, params?: any[]): Promise<QueryResult<T>> {
    if (!this.db) {
      throw new Error('SQLite database is not open');
    }

    const startTime = performance.now();
    const trimmed = sql.trim().toUpperCase();

    // A CTE can head a SELECT or a write; only statements that return columns are read
    const isReadingCte =
      /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*WITH\b/i.test(sql) &&
      this.db.prepare(sql).columns().length > 0;

    if (
      isReadingCte ||
      trimmed.startsWith('SELECT') ||
      trimmed.startsWith('PRAGMA') ||
      trimmed.startsWith('EXPLAIN')
    ) {
      const stmt = this.db.prepare(sql);
      stmt.setReadBigInts(true);
      const rows = (params && params.length > 0 ? stmt.all(...params) : stmt.all()).map(fromBigIntRow) as T[];
      const executionTimeMs = Math.round(performance.now() - startTime);

      return {
        rows,
        affectedRows: rows.length,
        executionTimeMs,
      };
    }

    // Mutations and DDL
    if (sql.includes(';') && (sql.match(/;/g)?.length ?? 0) > 1) {
      this.db.exec(sql);
      const executionTimeMs = Math.round(performance.now() - startTime);
      return {
        rows: [],
        executionTimeMs,
      };
    }

    const stmt = this.db.prepare(sql);
    stmt.setReadBigInts(true);
    const info = params && params.length > 0 ? stmt.run(...params) : stmt.run();
    const executionTimeMs = Math.round(performance.now() - startTime);

    return {
      rows: [],
      affectedRows: Number(info.changes),
      insertId: fromBigInt(info.lastInsertRowid),
      executionTimeMs,
    };
  }

  /** On the one connection every tab shares */
  public async hasOpenTransaction(): Promise<boolean> {
    return this.db?.isTransaction ?? false;
  }

  public async streamQuery(
    sql: string,
    onBatch: StreamBatchHandler,
    options: StreamQueryOptions = {}
  ): Promise<void> {
    if (!this.db) {
      throw new Error('SQLite database is not open');
    }
    const { signal } = options;
    throwIfAborted(signal);
    const stmt: any = this.db.prepare(sql);
    stmt.setReturnArrays(true);
    stmt.setReadBigInts(true);
    const batcher = new RowBatcher(onBatch, options.batchSize, signal);
    batcher.columns = uniqueColumnNames(stmt.columns().map((c: any) => c.name));
    for (const row of stmt.iterate(...(options.params ?? []))) {
      await batcher.push(toRecord(batcher.columns, row.map(fromBigInt)));
    }
    await batcher.finish();
  }

  public async listDatabases(): Promise<string[]> {
    if (!this.db) {
      throw new Error('SQLite database is not open');
    }
    const rows = this.db.prepare('PRAGMA database_list;').all() as any[];
    return rows.map((r) => r.name || 'main');
  }

  public async getServerInfo(): Promise<ServerInfo> {
    let sqliteVersion = '3.45.0';
    if (this.db) {
      try {
        const rows = this.db.prepare('SELECT sqlite_version() AS ver;').all() as any[];
        if (rows[0]?.ver) sqliteVersion = rows[0].ver;
      } catch {}
    }

    return {
      version: `node:sqlite (SQLite ${sqliteVersion}, Node.js ${process.versions.node})`,
      dialect: this.dialect,
      currentDatabase: this.resolvedPath === ':memory:' ? ':memory:' : path.basename(this.resolvedPath),
    };
  }
}
