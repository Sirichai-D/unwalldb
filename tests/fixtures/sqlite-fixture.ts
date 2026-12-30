// Live SQLite Fixture using Node 24 native node:sqlite DatabaseSync
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';

export interface SQLiteColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: any;
  pk: number;
}

export interface SQLiteTableInfo {
  name: string;
  columns: SQLiteColumnInfo[];
}

export interface SQLiteExecutionResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SQLiteFixtureOptions {
  inMemory?: boolean;
  filePath?: string;
  enableWAL?: boolean;
  pageSize?: number;
}

export class SQLiteFixture {
  public readonly filePath: string;
  public readonly isMemory: boolean;
  private db: DatabaseSync;
  private closed: boolean = false;
  private attachedAliases: Set<string> = new Set();
  private attachedFiles: Set<string> = new Set();

  constructor(options: SQLiteFixtureOptions = {}) {
    this.isMemory = options.inMemory ?? false;

    if (this.isMemory) {
      this.filePath = ':memory:';
    } else if (options.filePath) {
      this.filePath = path.resolve(options.filePath);
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    } else {
      const uniqueId = crypto.randomUUID();
      this.filePath = path.join(os.tmpdir(), `unwalldb-test-${uniqueId}.db`);
    }

    this.db = new DatabaseSync(this.filePath);

    if (!this.isMemory && (options.enableWAL ?? true)) {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec(`PRAGMA page_size = ${options.pageSize || 4096};`);
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
  }

  public exec(sql: string): void {
    this.ensureOpen();
    this.db.exec(sql);
  }

  public query<T = Record<string, any>>(sql: string, ...params: any[]): T[] {
    this.ensureOpen();
    const stmt = this.db.prepare(sql);
    const rows = stmt.all(...params);
    return rows as T[];
  }

  public queryOne<T = Record<string, any>>(sql: string, ...params: any[]): T | undefined {
    this.ensureOpen();
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...params);
    return row as T | undefined;
  }

  public execute(sql: string, ...params: any[]): SQLiteExecutionResult {
    this.ensureOpen();
    const stmt = this.db.prepare(sql);
    const result = stmt.run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }

  public createTable(tableName: string, columnDefs: string): void {
    this.ensureOpen();
    this.db.exec(`CREATE TABLE IF NOT EXISTS "${tableName}" (${columnDefs});`);
  }

  public insert(tableName: string, rows: Record<string, any>[]): number {
    this.ensureOpen();
    if (!rows || rows.length === 0) return 0;

    const sample = rows[0];
    const columns = Object.keys(sample);
    const placeholders = columns.map(() => '?').join(', ');
    const sql = `INSERT INTO "${tableName}" (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders});`;
    const stmt = this.db.prepare(sql);

    let totalChanges = 0;
    for (const row of rows) {
      const values = columns.map((col) => row[col]);
      const res = stmt.run(...values);
      totalChanges += Number(res.changes);
    }

    return totalChanges;
  }

  public getTableSchema(tableName: string): SQLiteColumnInfo[] {
    this.ensureOpen();
    const rows = this.query<SQLiteColumnInfo>(`PRAGMA table_info("${tableName}");`);
    return rows;
  }

  public listTables(): string[] {
    this.ensureOpen();
    const rows = this.query<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name;`
    );
    return rows.map((r) => r.name);
  }

  public getPragma(pragmaName: string): any {
    this.ensureOpen();
    const row = this.queryOne(`PRAGMA ${pragmaName};`);
    if (!row) return undefined;
    const keys = Object.keys(row);
    return keys.length > 0 ? (row as any)[keys[0]] : undefined;
  }

  public setPragma(pragmaName: string, value: string | number): void {
    this.ensureOpen();
    this.db.exec(`PRAGMA ${pragmaName} = ${value};`);
  }

  public attachDatabase(targetPath: string, alias: string): void {
    this.ensureOpen();
    const normalized = targetPath.replace(/\\/g, '/');
    this.db.exec(`ATTACH DATABASE '${normalized}' AS "${alias}";`);
    this.attachedAliases.add(alias);
    this.attachedFiles.add(targetPath);
  }

  public detachDatabase(alias: string): void {
    this.ensureOpen();
    this.db.exec(`DETACH DATABASE "${alias}";`);
    this.attachedAliases.delete(alias);
  }

  public isClosed(): boolean {
    return this.closed;
  }

  public close(): void {
    if (this.closed) return;
    try {
      // Detach any remaining attached databases
      for (const alias of Array.from(this.attachedAliases)) {
        try {
          this.db.exec(`DETACH DATABASE "${alias}";`);
        } catch {
          // Ignore detach errors during close
        }
      }
      this.attachedAliases.clear();
      this.db.close();
    } finally {
      this.closed = true;
    }
  }

  public teardown(): void {
    this.close();

    if (!this.isMemory && this.filePath) {
      this.deleteFileSafely(this.filePath);
      this.deleteFileSafely(this.filePath + '-wal');
      this.deleteFileSafely(this.filePath + '-shm');
    }

    for (const attached of this.attachedFiles) {
      if (attached !== ':memory:' && fs.existsSync(attached)) {
        this.deleteFileSafely(attached);
        this.deleteFileSafely(attached + '-wal');
        this.deleteFileSafely(attached + '-shm');
      }
    }
    this.attachedFiles.clear();
  }

  private deleteFileSafely(filePath: string): void {
    if (!fs.existsSync(filePath)) return;

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.unlinkSync(filePath);
        return;
      } catch (err: any) {
        if (err.code === 'EBUSY' || err.code === 'EPERM') {
          // Sleep briefly for Windows file lock release
          const waitTill = Date.now() + 50;
          while (Date.now() < waitTill) {}
        } else {
          break;
        }
      }
    }
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new Error('SQLite database is closed');
    }
  }
}

export function createSQLiteFixture(options?: SQLiteFixtureOptions): SQLiteFixture {
  return new SQLiteFixture(options);
}
