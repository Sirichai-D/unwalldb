import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { dialog, BrowserWindow } from 'electron';
import type {
  ServerProcessItem,
  ServerVariableItem,
  ServerMonitorSnapshot,
  KillProcessResult,
  FindInDatabaseOptions,
  FindTableMatch,
  FindInDatabaseResult,
  SnapshotBackupOptions,
  SnapshotBackupResult,
  SnapshotRestoreOptions,
  SnapshotRestoreResult,
  PrivilegeChangeOptions,
  PrivilegeChangeResult,
  HistoryLogReadResult,
} from '../../../shared/types/phase6';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { ConnectionManager, ActiveSession } from '../connection/connection-manager';
import { TableManager } from '../table/table-manager';
import { BSON } from 'mongodb';
import { HistoryLogger } from '../logger/history-logger';
import { quoteIdentifier, quoteTableName, formatSqlValue, escapeSqlString, isZonedType } from '../export/result-exporter';
import { openSnapshot } from '../connection/snapshot-session';
import { checkBackup, isBackupV2, readBackupRows, writeBackup } from './backup-file';
import { readPostgresStructure, pgName, pgTable, pgText } from './postgres-table-structure';

/** MySQL keeps the parts, so the statement can name the database restored into; PostgreSQL the statements */
interface SnapshotTrigger {
  name: string;
  sql?: string[];
  timing?: string;
  event?: string;
  body?: string;
  definer?: string;
  sqlMode?: string;
}

interface SnapshotTableEntry {
  name: string;
  ddl: string;
  /** Format 1 only: later files keep the rows apart from the entry */
  rows?: Record<string, any>[];
  /** Run ahead of `ddl`: schemas, types and sequences it needs */
  before?: string[];
  /** Run once every table has its rows, so nothing fires or is checked while they load */
  after?: string[];
  foreignKeys?: string[];
  /** MySQL and PostgreSQL, created last; absent in files from before triggers were saved */
  triggers?: SnapshotTrigger[];
  /** PostgreSQL: has a GENERATED ALWAYS identity column, whose saved values need saying so */
  identity?: boolean;
  /** MongoDB */
  indexes?: Record<string, any>[];
  /** MongoDB: validator, collation, capped size and the like */
  options?: Record<string, any>;
}

interface SnapshotPayload {
  version: number;
  dialect: DatabaseDialect;
  database: string;
  comment?: string;
  createdAt: string;
  /** Zone the rows were read in ('+00:00' for MySQL); absent in files from before it was recorded */
  timeZone?: string;
  /** PostgreSQL: every value is the server's own text */
  textValues?: boolean;
  /** MongoDB: documents are Extended JSON */
  ejson?: boolean;
  tables: SnapshotTableEntry[];
}

/** Hands a table's rows over batch by batch */
type ReadRows = (onBatch: (rows: Record<string, any>[]) => Promise<void>) => Promise<void>;
type RowsOf = (table: SnapshotTableEntry) => AsyncIterable<Record<string, any>[]>;
const BACKUP_BATCH = 500;

// binary values would come back from JSON as plain objects
const BINARY = '$unwalldbBinary';
const encodeBinary = (row: Record<string, any>) => {
  for (const [k, v] of Object.entries(row)) {
    if (v instanceof Uint8Array) row[k] = { [BINARY]: Buffer.from(v).toString('base64') };
  }
};
const decodeBinary = (row: Record<string, any>) => {
  for (const [k, v] of Object.entries(row)) {
    if (typeof v?.[BINARY] === 'string') row[k] = Buffer.from(v[BINARY], 'base64');
  }
};

/** A cursor command read to the end; query() alone answers with the first 101 documents */
async function readMongo(session: ActiveSession, command: Record<string, unknown>): Promise<any[]> {
  const res = await (session.adapter as any).queryDocuments(JSON.stringify(command), 0, crypto.randomUUID());
  return res.rows?.[0]?.cursor?.firstBatch || [];
}

const BACKUP_SCOPE = 'Backups hold tables, data, indexes and triggers only, not views, routines, events or grants.';

const ISO_INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

/**
 * Older backups hold dates as JSON instants (`...Z`) made from the server's text read as this
 * machine's local time; this machine's local wall clock gives that text back.
 */
function localWallText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const ms = d.getMilliseconds();
  return (
    `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${ms ? '.' + p(ms, 3) : ''}`
  );
}

export class AdminDiagnosticsService {
  constructor(
    private readonly connectionManager: ConnectionManager,
    _tableManager: TableManager,
    private readonly historyLogger?: HistoryLogger
  ) {}

  public async getServerMonitor(
    sessionId: string,
    database?: string
  ): Promise<ServerMonitorSnapshot> {
    const startTime = performance.now();
    const session = this.connectionManager.getSession(sessionId);
    if (!session) {
      return {
        success: false,
        dialect: 'sqlite',
        processes: [],
        variables: [],
        statusMetrics: [],
        executionTimeMs: Math.round(performance.now() - startTime),
        error: `Invalid or disconnected session: ${sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    const processes: ServerProcessItem[] = [];
    const variables: ServerVariableItem[] = [];
    const statusMetrics: ServerVariableItem[] = [];

    try {
      if (dialect === 'mysql') {
        const procRes = await session.adapter.query<any>('SHOW FULL PROCESSLIST');
        for (const row of procRes.rows) {
          processes.push({
            id: row.Id ?? row.id ?? '',
            user: String(row.User ?? ''),
            host: row.Host ? String(row.Host) : undefined,
            database: row.db ? String(row.db) : undefined,
            command: String(row.Command ?? ''),
            timeSec: Number(row.Time ?? 0),
            state: row.State ? String(row.State) : undefined,
            query: row.Info ? String(row.Info) : undefined,
          });
        }

        const varRes = await session.adapter.query<any>('SHOW GLOBAL VARIABLES');
        for (const row of varRes.rows) {
          variables.push({
            name: String(row.Variable_name ?? ''),
            value: String(row.Value ?? ''),
          });
        }

        const statusRes = await session.adapter.query<any>('SHOW GLOBAL STATUS');
        for (const row of statusRes.rows) {
          statusMetrics.push({
            name: String(row.Variable_name ?? ''),
            value: String(row.Value ?? ''),
          });
        }
      } else if (dialect === 'postgres') {
        const procRes = await session.adapter.query<any>(
          `SELECT pid, usename, client_addr, datname, state, COALESCE(EXTRACT(EPOCH FROM (now() - query_start))::int, 0) AS time_sec, query FROM pg_stat_activity`
        );
        for (const row of procRes.rows) {
          processes.push({
            id: row.pid ?? '',
            user: String(row.usename ?? ''),
            host: row.client_addr ? String(row.client_addr) : undefined,
            database: row.datname ? String(row.datname) : undefined,
            command: String(row.state ?? 'active'),
            timeSec: Number(row.time_sec ?? 0),
            state: row.state ? String(row.state) : undefined,
            query: row.query ? String(row.query) : undefined,
          });
        }

        try {
          const varRes = await session.adapter.query<any>('SELECT name, setting FROM pg_settings ORDER BY name');
          for (const row of varRes.rows) {
            variables.push({
              name: String(row.name ?? ''),
              value: String(row.setting ?? ''),
            });
          }
        } catch {
          const showRes = await session.adapter.query<any>('SHOW ALL');
          for (const row of showRes.rows) {
            variables.push({
              name: String(row.name ?? ''),
              value: String(row.setting ?? ''),
            });
          }
        }

        const statRes = await session.adapter.query<any>(
          'SELECT datname, numbackends, xact_commit, xact_rollback, blks_read, blks_hit FROM pg_stat_database'
        );
        for (const row of statRes.rows) {
          const dbLabel = row.datname || 'global';
          statusMetrics.push(
            { name: `${dbLabel}.numbackends`, value: String(row.numbackends ?? 0) },
            { name: `${dbLabel}.xact_commit`, value: String(row.xact_commit ?? 0) },
            { name: `${dbLabel}.xact_rollback`, value: String(row.xact_rollback ?? 0) },
            { name: `${dbLabel}.blks_read`, value: String(row.blks_read ?? 0) },
            { name: `${dbLabel}.blks_hit`, value: String(row.blks_hit ?? 0) }
          );
        }
      } else if (dialect === 'mongodb') {
        try {
          const opRes = await session.adapter.query<any>(JSON.stringify({ currentOp: true }));
          const inprog = opRes.rows?.[0]?.inprog || [];
          for (const op of inprog) {
            processes.push({
              id: op.opid ?? '',
              user: String(op.effectiveUsers?.[0]?.user ?? 'mongodb'),
              host: op.client ? String(op.client) : undefined,
              database: op.ns ? String(op.ns).split('.')[0] : undefined,
              command: String(op.op ?? 'op'),
              timeSec: Number(op.secs_running ?? 0),
              state: op.active ? 'active' : 'idle',
              query: op.command ? JSON.stringify(op.command) : undefined,
            });
          }
        } catch {
          // Safe fallback on restricted MongoDB instances
        }

        try {
          const paramRes = await session.adapter.query<any>(JSON.stringify({ getParameter: '*' }));
          const doc = paramRes.rows?.[0] || {};
          for (const [k, v] of Object.entries(doc)) {
            if (k !== 'ok') {
              variables.push({ name: k, value: typeof v === 'object' ? JSON.stringify(v) : String(v) });
            }
          }
        } catch {
          // Safe fallback
        }

        try {
          const statusRes = await session.adapter.query<any>(JSON.stringify({ serverStatus: 1 }));
          const doc = statusRes.rows?.[0] || {};
          if (doc.version) statusMetrics.push({ name: 'version', value: String(doc.version) });
          if (doc.uptime !== undefined) statusMetrics.push({ name: 'uptime', value: String(doc.uptime) });
          if (doc.connections) {
            statusMetrics.push({ name: 'connections.current', value: String(doc.connections.current ?? 0) });
            statusMetrics.push({ name: 'connections.available', value: String(doc.connections.available ?? 0) });
          }
        } catch {
          // Safe fallback
        }
      } else {
        // SQLite
        processes.push({
          id: 1,
          user: 'local',
          host: 'localhost',
          database: database || session.profile.filePath || session.profile.database || ':memory:',
          command: 'Query',
          timeSec: 0,
          state: 'active',
          query: 'SQLite Embedded Connection',
        });

        const pragmas = ['journal_mode', 'page_size', 'cache_size', 'foreign_keys', 'encoding'];
        for (const pragma of pragmas) {
          try {
            const pRes = await session.adapter.query<any>(`PRAGMA ${pragma};`);
            const firstRow = pRes.rows?.[0];
            const val = firstRow ? Object.values(firstRow)[0] : '';
            variables.push({ name: pragma, value: String(val ?? '') });
          } catch {
            // Ignore unsupported pragma
          }
        }

        try {
          const verRes = await session.adapter.query<any>('SELECT sqlite_version() AS version;');
          statusMetrics.push({
            name: 'sqlite_version',
            value: String(verRes.rows?.[0]?.version ?? ''),
          });
        } catch {
          // Ignore
        }
        try {
          const pcRes = await session.adapter.query<any>('PRAGMA page_count;');
          const firstRow = pcRes.rows?.[0];
          const val = firstRow ? Object.values(firstRow)[0] : 0;
          statusMetrics.push({ name: 'page_count', value: String(val ?? 0) });
        } catch {
          // Ignore
        }
      }

      return {
        success: true,
        dialect,
        processes,
        variables,
        statusMetrics,
        executionTimeMs: Math.round(performance.now() - startTime),
      };
    } catch (err: any) {
      return {
        success: false,
        dialect,
        processes,
        variables,
        statusMetrics,
        executionTimeMs: Math.round(performance.now() - startTime),
        error: err.message || 'Failed to collect server monitor metrics',
      };
    }
  }

  public async killProcess(
    sessionId: string,
    processId: string | number
  ): Promise<KillProcessResult> {
    const session = this.connectionManager.getSession(sessionId);
    if (!session) {
      return {
        success: false,
        processId,
        error: `Invalid or disconnected session: ${sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    if (dialect === 'sqlite') {
      return {
        success: false,
        processId,
        error: 'Killing processes is not supported in embedded SQLite',
      };
    }

    const rawId = String(processId).trim();
    if (!/^\d+$/.test(rawId)) {
      return {
        success: false,
        processId,
        error: `Invalid numeric process ID: ${processId}`,
      };
    }

    const numericId = Number(rawId);

    try {
      if (dialect === 'mysql') {
        await session.adapter.query(`KILL ${numericId}`);
      } else if (dialect === 'postgres') {
        await session.adapter.query('SELECT pg_terminate_backend($1)', [numericId]);
      } else if (dialect === 'mongodb') {
        await session.adapter.query(JSON.stringify({ killOp: 1, op: numericId }));
      }

      return {
        success: true,
        processId: numericId,
        message: `Terminated process ${numericId}`,
      };
    } catch (err: any) {
      return {
        success: false,
        processId,
        error: err.message || `Failed to kill process ${processId}`,
      };
    }
  }

  public async findInDatabase(options: FindInDatabaseOptions): Promise<FindInDatabaseResult> {
    const startTime = performance.now();
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    if (!session) {
      return {
        success: false,
        query: options.query,
        totalMatches: 0,
        tableMatches: [],
        executionTimeMs: Math.round(performance.now() - startTime),
        error: `Invalid or disconnected session: ${options.sessionId}`,
      };
    }

    const searchText = options.query ?? '';
    if (searchText.length === 0) {
      return {
        success: false,
        query: searchText,
        totalMatches: 0,
        tableMatches: [],
        executionTimeMs: Math.round(performance.now() - startTime),
        error: 'Search query cannot be empty',
      };
    }

    let regex: RegExp | null = null;
    if (options.isRegex) {
      try {
        regex = new RegExp(searchText, options.caseSensitive ? '' : 'i');
      } catch (err: any) {
        return {
          success: false,
          query: searchText,
          totalMatches: 0,
          tableMatches: [],
          executionTimeMs: Math.round(performance.now() - startTime),
          error: `Invalid regular expression: ${err.message}`,
        };
      }
    }

    const needle = options.caseSensitive ? searchText : searchText.toLowerCase();
    const maxSample = options.maxRowsPerTable ?? 20;
    const tableMatches: FindTableMatch[] = [];
    let totalMatches = 0;

    try {
      const targetTables =
        options.tables && options.tables.length > 0
          ? options.tables
          : await this.listTablesForSession(session, options.database);

      for (const tableName of targetTables) {
        const matchedCols = new Set<string>();
        const sampleRows: Record<string, any>[] = [];
        let tableMatchCount = 0;

        await this.forEachRow(session, options.database, tableName, (row) => {
          let rowMatched = false;
          for (const [col, val] of Object.entries(row)) {
            if (val === null || val === undefined) continue;
            const strVal =
              val instanceof Date
                ? val.toISOString()
                : typeof val === 'object'
                  ? JSON.stringify(val)
                  : String(val);

            const isHit = regex
              ? regex.test(strVal)
              : (options.caseSensitive ? strVal : strVal.toLowerCase()).includes(needle);

            if (isHit) {
              matchedCols.add(col);
              rowMatched = true;
            }
          }

          if (rowMatched) {
            tableMatchCount++;
            if (sampleRows.length < maxSample) {
              sampleRows.push(row);
            }
          }
        });

        if (tableMatchCount > 0) {
          totalMatches += tableMatchCount;
          tableMatches.push({
            tableName,
            matchedColumns: Array.from(matchedCols),
            matchCount: tableMatchCount,
            sampleRows,
          });
        }
      }

      return {
        success: true,
        query: searchText,
        totalMatches,
        tableMatches,
        executionTimeMs: Math.round(performance.now() - startTime),
      };
    } catch (err: any) {
      return {
        success: false,
        query: searchText,
        totalMatches,
        tableMatches,
        executionTimeMs: Math.round(performance.now() - startTime),
        error: err.message || 'Search failed',
      };
    }
  }

  public async createBackup(
    options: SnapshotBackupOptions,
    mainWindow?: BrowserWindow | null
  ): Promise<SnapshotBackupResult> {
    const startTime = performance.now();
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    if (!session) {
      return {
        success: false,
        tableCount: 0,
        totalRows: 0,
        bytesWritten: 0,
        executionTimeMs: Math.round(performance.now() - startTime),
        error: `Invalid or disconnected session: ${options.sessionId}`,
      };
    }

    try {
      let targetPath = options.filePath?.trim();
      if (!targetPath) {
        const dialogRes = await dialog.showSaveDialog(mainWindow || (undefined as any), {
          title: 'Save Database Snapshot Backup',
          defaultPath: `${options.database || 'database'}_backup.dbbak`,
          filters: [
            { name: 'UnwallDB Snapshot (*.dbbak)', extensions: ['dbbak'] },
            { name: 'All Files (*.*)', extensions: ['*'] },
          ],
        });
        if (dialogRes.canceled || !dialogRes.filePath) {
          return {
            success: false,
            tableCount: 0,
            totalRows: 0,
            bytesWritten: 0,
            executionTimeMs: Math.round(performance.now() - startTime),
            cancelled: true,
          };
        }
        targetPath = dialogRes.filePath;
      }

      const tableNames =
        options.tables && options.tables.length > 0
          ? options.tables
          : await this.listTablesForSession(session, options.database);

      const dialect = session.profile.dialect;
      const header: Omit<SnapshotPayload, 'version' | 'tables'> & { tables: string[] } = {
        dialect,
        database: options.database,
        comment: options.comment,
        createdAt: new Date().toISOString(),
        // MySQL TIMESTAMP values and defaults are read in UTC, so a server in another zone restores the same instants
        ...(dialect === 'mysql' ? { timeZone: '+00:00' } : {}),
        ...(dialect === 'postgres' ? { textValues: true } : {}),
        ...(dialect === 'mongodb' ? { ejson: true } : {}),
        tables: tableNames,
      };

      const backupDir = path.dirname(path.resolve(targetPath));
      if (backupDir && !fs.existsSync(backupDir)) {
        await fs.promises.mkdir(backupDir, { recursive: true });
      }

      // one snapshot for all tables, so a child row is never saved without its parent
      const snapshot = await openSnapshot(this.connectionManager, session, options.sessionId, options.database);
      let written: Awaited<ReturnType<typeof writeBackup>>;
      try {
        written = await writeBackup(targetPath, header, async (file) => {
          for (const tableName of tableNames) {
            const { entry, read } = await this.readTable(snapshot.session, options.database, tableName);
            await file.table(entry, read);
          }
        });
      } finally {
        await snapshot.close?.();
      }

      return {
        success: true,
        filePath: targetPath,
        tableCount: written.tables,
        totalRows: written.rows,
        bytesWritten: written.bytes,
        executionTimeMs: Math.round(performance.now() - startTime),
      };
    } catch (err: any) {
      return {
        success: false,
        tableCount: 0,
        totalRows: 0,
        bytesWritten: 0,
        executionTimeMs: Math.round(performance.now() - startTime),
        error: err.message || 'Snapshot backup failed',
      };
    }
  }

  public async restoreBackup(
    options: SnapshotRestoreOptions,
    mainWindow?: BrowserWindow | null
  ): Promise<SnapshotRestoreResult> {
    const startTime = performance.now();
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    if (!session) {
      return {
        success: false,
        restoredTables: 0,
        restoredRows: 0,
        executionTimeMs: Math.round(performance.now() - startTime),
        error: `Invalid or disconnected session: ${options.sessionId}`,
      };
    }

    // what a failed restore has to own up to
    const done = { tables: 0, rows: 0, dropped: [] as string[], created: [] as string[], table: '' };
    let undone = false;
    let dialect = session.profile.dialect;
    let entries: SnapshotTableEntry[] = [];
    const failedTriggers: string[] = [];
    let note: string | undefined;

    try {
      let sourcePath = options.filePath?.trim();
      if (!sourcePath) {
        const dialogRes = await dialog.showOpenDialog(mainWindow || (undefined as any), {
          title: 'Open Database Snapshot Backup',
          properties: ['openFile'],
          filters: [
            { name: 'UnwallDB Snapshot (*.dbbak)', extensions: ['dbbak'] },
            { name: 'All Files (*.*)', extensions: ['*'] },
          ],
        });
        if (dialogRes.canceled || !dialogRes.filePaths || dialogRes.filePaths.length === 0) {
          return {
            success: false,
            restoredTables: 0,
            restoredRows: 0,
            executionTimeMs: Math.round(performance.now() - startTime),
            cancelled: true,
          };
        }
        sourcePath = dialogRes.filePaths[0];
      }

      let snapshot: SnapshotPayload;
      const streamed = await isBackupV2(sourcePath);
      if (streamed) {
        const checked = await checkBackup<SnapshotPayload, SnapshotTableEntry>(sourcePath);
        snapshot = { ...checked.header, tables: checked.tables };
      } else {
        const compressed = await fs.promises.readFile(sourcePath);
        snapshot = JSON.parse(zlib.gunzipSync(compressed).toString('utf8'));
      }

      const selectedSet =
        options.tables && options.tables.length > 0 ? new Set(options.tables) : null;
      const tablesToRestore = (snapshot.tables || []).filter(
        (t) => !selectedSet || selectedSet.has(t.name)
      );

      dialect = session.profile.dialect;
      entries = tablesToRestore;
      if (dialect !== 'mongodb') {
        const unsaved = dialect !== 'sqlite' && tablesToRestore.some((t) => !t.triggers);
        note = unsaved ? `${BACKUP_SCOPE} This file has no triggers; dropped tables lose theirs.` : BACKUP_SCOPE;
      }
      const useTx = options.useTransaction !== false && dialect !== 'mongodb';
      // MySQL commits on its own at any table DDL, which ends the transaction
      let committedByDdl = false;
      const tableDdl = async (adapter: ActiveSession['adapter'], sql: string) => {
        await adapter.query(sql);
        if (dialect === 'mysql') committedByDdl = true;
      };

      // A connection of its own: other tabs' statements stay out of the transaction, and the
      // settings made here go away with it (SQLite and MongoDB have only the one connection)
      const job = await this.connectionManager.openJobSession(options.sessionId, options.database);
      const { adapter } = job.session;
      let foreignKeysWereOn = false;
      let reader: ReturnType<typeof readBackupRows> | undefined;
      const rowsOf: RowsOf = async function* (table) {
        // 100 rows at a time for SQL, as the INSERTs take them
        if (reader) return yield* reader.of(table.name, dialect === 'mongodb' ? 1000 : 100);
        const rows = table.rows ?? [];
        for (let i = 0; i < rows.length; i += 1000) yield rows.slice(i, i + 1000);
      };
      try {
        // The rows were read in this zone; restore them in it
        if (dialect === 'mysql' && snapshot.timeZone) {
          await adapter.query(`SET time_zone = ${formatSqlValue(snapshot.timeZone, 'mysql')}`);
        }
        if (dialect === 'mysql') {
          await adapter.query('SET FOREIGN_KEY_CHECKS = 0');
        }
        if (dialect === 'sqlite') {
          // ignored inside a transaction, so it goes first
          const res = await adapter.query<any>('PRAGMA foreign_keys');
          if (Number(res.rows?.[0]?.foreign_keys) === 1) {
            await adapter.query('PRAGMA foreign_keys = OFF');
            foreignKeysWereOn = true;
          }
        }

        if (useTx) {
          await adapter.query('BEGIN');
        }
        if (streamed) reader = readBackupRows(sourcePath);

        if (dialect === 'mongodb') {
          await this.restoreCollections(job.session, tablesToRestore, rowsOf, Boolean(options.dropExisting), Boolean(snapshot.ejson), done);
        } else {
          const target = (name: string) =>
            dialect === 'postgres' && snapshot.textValues
              ? pgTable(name)
              : this.qualifyTable(dialect, options.database, name);
          const existing = new Set<string>();
          for (const table of tablesToRestore) {
            if (await this.tableExists(job.session, options.database, table.name)) existing.add(table.name);
          }

          if (options.dropExisting && dialect === 'postgres' && tablesToRestore.length > 0) {
            // in one statement, so tables that reference each other can go
            await tableDdl(adapter, `DROP TABLE IF EXISTS ${tablesToRestore.map((t) => target(t.name)).join(', ')}`);
            done.dropped.push(...existing);
          }

          const fresh: SnapshotTableEntry[] = [];
          for (const table of tablesToRestore) {
            done.table = table.name;
            const qualifiedTable = target(table.name);
            if (options.dropExisting && dialect !== 'postgres') {
              await tableDdl(adapter, `DROP TABLE IF EXISTS ${qualifiedTable}`);
              if (existing.has(table.name)) done.dropped.push(table.name);
            }
            const isNew = options.dropExisting || !existing.has(table.name);

            if (table.ddl && table.ddl.trim()) {
              for (const sql of table.before ?? []) await adapter.query(sql);
              let ddl = table.ddl.trim();
              if (!options.dropExisting && /^CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/i.test(ddl)) {
                ddl = ddl.replace(/^CREATE\s+TABLE\s+/i, 'CREATE TABLE IF NOT EXISTS ');
              }
              await tableDdl(adapter, ddl);
              if (isNew) {
                done.created.push(table.name);
                fresh.push(table);
              }
            }

            // A file from before zones were recorded: PostgreSQL zoned columns keep the instant as is
            const unzoned = !snapshot.timeZone && !snapshot.textValues && (dialect === 'mysql' || dialect === 'postgres');
            let zoned: Set<string> | undefined;
            for await (const rows of rowsOf(table)) {
              rows.forEach(decodeBinary);
              if (unzoned) {
                if (!zoned) {
                  zoned = new Set<string>();
                  if (dialect === 'postgres') {
                    // Read here: only this connection sees a table the open transaction created
                    const meta = await adapter.query<{ name: string; type: string }>(
                      `SELECT attname AS name, format_type(atttypid, atttypmod) AS type FROM pg_attribute
                       WHERE attrelid = to_regclass(${formatSqlValue(qualifiedTable, 'postgres')})
                         AND attnum > 0 AND NOT attisdropped`
                    );
                    for (const col of meta.rows) if (isZonedType(col.type)) zoned.add(col.name);
                  }
                }
                for (const row of rows) {
                  for (const [k, v] of Object.entries(row)) {
                    if (typeof v === 'string' && ISO_INSTANT.test(v) && !zoned.has(k)) row[k] = localWallText(v);
                  }
                }
              }

              const cols = Object.keys(rows[0]);
              const quotedCols = cols.map((c) => quoteIdentifier(c, dialect)).join(', ');
              const overriding = table.identity ? ' OVERRIDING SYSTEM VALUE' : '';
              const batchSize = 100;

              for (let i = 0; i < rows.length; i += batchSize) {
                const chunk = rows.slice(i, i + batchSize);
                const tuples = chunk.map((row) => `(${cols.map((c) => formatSqlValue(row[c], dialect)).join(', ')})`);
                await adapter.query(
                  `INSERT INTO ${qualifiedTable} (${quotedCols})${overriding} VALUES ${tuples.join(', ')}`
                );
                done.rows += chunk.length;
              }
            }

            done.tables++;
          }

          // tables that were already there keep their own indexes, triggers, keys and counters
          for (const table of fresh) {
            done.table = table.name;
            for (const sql of table.after ?? []) await adapter.query(sql);
          }
          for (const table of fresh) {
            done.table = table.name;
            for (const sql of table.foreignKeys ?? []) await adapter.query(sql);
          }
          // each on its own: one that fails does not take the data or the other triggers with it
          for (const table of fresh) {
            for (const trigger of table.triggers ?? []) {
              const savepoint = useTx && dialect === 'postgres';
              if (savepoint) await adapter.query('SAVEPOINT unwalldb_trigger');
              try {
                if (dialect === 'mysql') {
                  committedByDdl = true;
                  await this.createMysqlTrigger(adapter, options.database, table.name, trigger);
                } else {
                  for (const sql of trigger.sql ?? []) await adapter.query(sql);
                }
              } catch (err: any) {
                if (savepoint) await adapter.query('ROLLBACK TO SAVEPOINT unwalldb_trigger');
                failedTriggers.push(`${trigger.name} on ${table.name}: ${err.message}`);
              }
            }
          }
        }

        if (useTx) {
          await adapter.query('COMMIT');
        }
      } catch (innerErr) {
        if (useTx) {
          try {
            await adapter.query('ROLLBACK');
            undone = !committedByDdl;
          } catch {
            // Ignore rollback errors
          }
        }
        throw innerErr;
      } finally {
        await reader?.close();
        if (foreignKeysWereOn) await adapter.query('PRAGMA foreign_keys = ON').catch(() => {});
        await job.close();
      }

      return {
        success: failedTriggers.length === 0,
        filePath: sourcePath,
        restoredTables: done.tables,
        restoredRows: done.rows,
        executionTimeMs: Math.round(performance.now() - startTime),
        note,
        ...(failedTriggers.length
          ? { error: `Tables and data were restored, but these triggers have problems — ${failedTriggers.join('; ')}` }
          : {}),
      };
    } catch (err: any) {
      let error: string = err.message || 'Snapshot restore failed';
      const changed = !undone && done.dropped.length + done.created.length + done.tables + done.rows > 0;
      if (changed) {
        const notes = [
          done.dropped.length ? `dropped: ${done.dropped.join(', ')}` : '',
          done.created.length ? `created: ${done.created.join(', ')}` : '',
          `failed at table ${done.table}`,
        ].filter(Boolean);
        error += ` — These changes remain (${notes.join('; ')}).`;
        if (dialect === 'mysql') {
          error += ' MySQL cannot roll back table DDL.';
          const lost = entries
            .filter((t) => done.dropped.includes(t.name) || done.created.includes(t.name))
            .flatMap((t) => (t.triggers ?? []).map((trigger) => trigger.name));
          if (lost.length) error += ` Triggers not recreated: ${lost.join(', ')}.`;
        }
      }
      return {
        success: false,
        restoredTables: changed ? done.tables : 0,
        restoredRows: changed ? done.rows : 0,
        executionTimeMs: Math.round(performance.now() - startTime),
        error,
      };
    }
  }

  private async createMysqlTrigger(
    adapter: ActiveSession['adapter'],
    database: string | undefined,
    table: string,
    trigger: SnapshotTrigger
  ): Promise<void> {
    const definer = String(trigger.definer);
    const at = definer.lastIndexOf('@');
    const account = `${quoteIdentifier(definer.slice(0, at), 'mysql')}@${quoteIdentifier(definer.slice(at + 1), 'mysql')}`;
    await adapter.query(`SET sql_mode = ${formatSqlValue(trigger.sqlMode ?? '', 'mysql')}`);
    try {
      await adapter.query(
        `CREATE DEFINER = ${account} TRIGGER ${this.qualifyTable('mysql', database, trigger.name)} ` +
          `${trigger.timing} ${trigger.event} ON ${this.qualifyTable('mysql', database, table)} FOR EACH ROW ${trigger.body}`
      );
    } catch (err: any) {
      if (!/SET_USER_ID|SET_ANY_DEFINER|definer|Access denied; you need/i.test(err.message)) throw err;
      throw new Error(`cannot set DEFINER ${definer} (no privilege, or no such user): ${err.message}`);
    }
    // a privileged account may name a user that is not there; every write to the table then fails
    const warnings = (await adapter.query<any>('SHOW WARNINGS')).rows;
    if (warnings.some((w) => Number(w.Code) === 1449)) {
      throw new Error(`created, but DEFINER ${definer} does not exist here, so writes to the table fail until it does`);
    }
  }

  private async tableExists(session: ActiveSession, database: string | undefined, name: string): Promise<boolean> {
    const dialect = session.profile.dialect;
    const sql =
      dialect === 'sqlite'
        ? `SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ${formatSqlValue(name, dialect)}`
        : dialect === 'mysql'
          ? `SELECT 1 AS found FROM information_schema.TABLES
             WHERE TABLE_SCHEMA = COALESCE(NULLIF(${formatSqlValue(database ?? '', dialect)}, ''), DATABASE())
               AND TABLE_NAME = ${formatSqlValue(name, dialect)}`
          : `SELECT 1 AS found WHERE to_regclass(${pgText(pgTable(name))}) IS NOT NULL`;
    const res = await session.adapter.query<any>(sql);
    return (res.rows?.length ?? 0) > 0;
  }

  private async restoreCollections(
    session: ActiveSession,
    collections: SnapshotTableEntry[],
    rowsOf: RowsOf,
    dropExisting: boolean,
    ejson: boolean,
    done: { tables: number; rows: number; dropped: string[]; created: string[]; table: string }
  ): Promise<void> {
    const { adapter } = session;
    const existing = new Set(
      (await readMongo(session, { listCollections: 1, nameOnly: true })).map((c) => String(c.name))
    );
    for (const collection of collections) {
      const { name, indexes, options } = collection;
      done.table = name;
      if (dropExisting && existing.has(name)) {
        await adapter.query(JSON.stringify({ drop: name }));
        done.dropped.push(name);
      }
      if (dropExisting || !existing.has(name)) {
        await adapter.query(JSON.stringify({ create: name, ...options }));
        done.created.push(name);
      }
      for await (const rows of rowsOf(collection)) {
        // older files hold plain JSON
        const { inserted, error } = await (adapter as any).importDocuments(name, rows, ejson);
        done.rows += inserted;
        if (error) throw new Error(error);
      }
      if (indexes?.length && done.created.includes(name)) {
        await adapter.query(JSON.stringify({ createIndexes: name, indexes }));
      }
      done.tables++;
    }
  }

  public async managePrivilege(options: PrivilegeChangeOptions): Promise<PrivilegeChangeResult> {
    const startTime = performance.now();
    const session = this.connectionManager.getSession(options.sessionId);
    if (!session) {
      return {
        success: false,
        sql: '',
        applied: false,
        executionTimeMs: Math.round(performance.now() - startTime),
        error: `Invalid or disconnected session: ${sessionIdError(options.sessionId)}`,
      };
    }

    const dialect = session.profile.dialect;
    const sql = this.buildPrivilegeSql(dialect, options);
    let applied = false;

    try {
      if (options.applyImmediately && (dialect === 'mysql' || dialect === 'postgres')) {
        await session.adapter.query(sql);
        applied = true;
      }

      if (this.historyLogger) {
        // The log is plain text: build its copy of the statement without the password
        const loggedSql = this.buildPrivilegeSql(dialect, { ...options, password: '***' });
        this.historyLogger
          .log({
            action: 'MANAGE_PRIVILEGE',
            database: options.database || '',
            status: 'SUCCESS',
            details: `${options.action.toUpperCase()} for ${options.username} (applied=${applied}): ${loggedSql}`,
            durationMs: Math.round(performance.now() - startTime),
          })
          .catch(() => {});
      }

      return {
        success: true,
        sql,
        applied,
        executionTimeMs: Math.round(performance.now() - startTime),
      };
    } catch (err: any) {
      return {
        success: false,
        sql,
        applied: false,
        executionTimeMs: Math.round(performance.now() - startTime),
        error: err.message || 'Failed to manage privilege',
      };
    }
  }

  public async getHistoryLogs(limit: number = 200): Promise<HistoryLogReadResult> {
    const logger = this.historyLogger || HistoryLogger.getInstance();
    try {
      const entries = await logger.readRecentLogs(limit);
      return {
        success: true,
        logFilePath: logger.getLogFilePath(),
        entries,
      };
    } catch (err: any) {
      return {
        success: false,
        logFilePath: logger.getLogFilePath(),
        entries: [],
        error: err.message || 'Failed to read history logs',
      };
    }
  }

  public async clearHistoryLogs(): Promise<{ success: boolean }> {
    const logger = this.historyLogger || HistoryLogger.getInstance();
    try {
      await logger.clearLogs();
      return { success: true };
    } catch {
      return { success: false };
    }
  }

  // ==========================================================================
  // Private Helpers
  // ==========================================================================

  private buildPrivilegeSql(dialect: DatabaseDialect, options: PrivilegeChangeOptions): string {
    const user = options.username.trim();
    const host = (options.host || '%').trim();
    const privs =
      options.privileges && options.privileges.length > 0
        ? options.privileges.map((p) => p.trim().toUpperCase()).join(', ')
        : 'SELECT';
    const db = options.database?.trim() || '*';
    const tbl = options.table?.trim() || '*';

    if (dialect === 'sqlite') {
      return `-- SQLite does not support server-level user privileges (${options.action.toUpperCase()} for ${user})`;
    }
    if (dialect === 'mongodb') {
      return `// MongoDB privilege preview: ${options.action} [${privs}] on ${db}.${tbl} for ${user}`;
    }

    if (dialect === 'mysql') {
      const escUser = `${escapeSqlString(user, 'mysql')}@${escapeSqlString(host, 'mysql')}`;
      if (options.action === 'create_user') {
        const pwd = escapeSqlString(options.password || '', 'mysql');
        return `CREATE USER IF NOT EXISTS ${escUser} IDENTIFIED BY ${pwd};`;
      }
      const dbPart = db === '*' ? '*' : quoteIdentifier(db, 'mysql');
      const tblPart = tbl === '*' ? '*' : quoteIdentifier(tbl, 'mysql');
      const target = `${dbPart}.${tblPart}`;
      if (options.action === 'grant') {
        return `GRANT ${privs} ON ${target} TO ${escUser};`;
      }
      return `REVOKE ${privs} ON ${target} FROM ${escUser};`;
    }

    // PostgreSQL
    const qUser = quoteIdentifier(user, 'postgres');
    if (options.action === 'create_user') {
      const pwd = (options.password || '').replace(/'/g, "''");
      return `CREATE USER ${qUser} WITH PASSWORD '${pwd}';`;
    }
    const target =
      tbl === '*'
        ? `ALL TABLES IN SCHEMA ${quoteIdentifier(db === '*' ? 'public' : db, 'postgres')}`
        : `TABLE ${quoteTableName(tbl, 'postgres')}`;
    if (options.action === 'grant') {
      return `GRANT ${privs} ON ${target} TO ${qUser};`;
    }
    return `REVOKE ${privs} ON ${target} FROM ${qUser};`;
  }

  private qualifyTable(dialect: DatabaseDialect, database: string | undefined, tableName: string): string {
    if (dialect === 'mysql' && database && database.trim() && !tableName.includes('.')) {
      return `${quoteIdentifier(database.trim(), 'mysql')}.${quoteIdentifier(tableName, 'mysql')}`;
    }
    return quoteTableName(tableName, dialect);
  }

  private async listTablesForSession(session: ActiveSession, database?: string): Promise<string[]> {
    const dialect = session.profile.dialect;
    if (dialect === 'sqlite') {
      const res = await session.adapter.query<any>(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
      );
      return res.rows.map((r) => String(r.name));
    }
    if (dialect === 'mysql') {
      const dbClause = database ? ` FROM ${quoteIdentifier(database, 'mysql')}` : '';
      const res = await session.adapter.query<any>(`SHOW FULL TABLES${dbClause}`);
      return res.rows
        .filter((r) => {
          const vals = Object.values(r);
          return vals[1] !== 'VIEW';
        })
        .map((r) => String(Object.values(r)[0]));
    }
    if (dialect === 'postgres') {
      const res = await session.adapter.query<any>(
        `SELECT table_schema AS schema, table_name AS name
         FROM information_schema.tables
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
           AND table_schema NOT LIKE 'pg_toast%'
           AND table_schema NOT LIKE 'pg_temp_%'
           AND table_type = 'BASE TABLE'
         ORDER BY CASE WHEN table_schema = 'public' THEN 0 ELSE 1 END, table_schema ASC, table_name ASC`
      );
      return res.rows
        .map((r) => {
          const schema = String(r.schema ?? 'public');
          const name = String(r.name ?? '');
          if (!name) return '';
          return schema === 'public' ? name : `${schema}.${name}`;
        })
        .filter(Boolean);
    }
    // MongoDB: views hold no documents of their own, and system.* belongs to the server
    const collections = await readMongo(session, { listCollections: 1 });
    return collections
      .filter((c) => c.type !== 'view' && !String(c.name).startsWith('system.'))
      .map((c) => String(c.name));
  }

  /** Every row of a table, never holding more than a batch of them */
  private async forEachRow(
    session: ActiveSession,
    database: string | undefined,
    tableName: string,
    visit: (row: Record<string, any>) => void
  ): Promise<void> {
    const dialect = session.profile.dialect;
    if (dialect === 'mongodb') {
      // a cursor, so the collection is never held in memory at once
      const cursor = (session.adapter as any).client.db(session.profile.database || 'admin').collection(tableName).find();
      for await (const row of cursor) visit(row);
      return;
    }
    const qualified = this.qualifyTable(dialect, database, tableName);
    await session.adapter.streamQuery!(`SELECT * FROM ${qualified}`, (rows) => rows.forEach(visit), { database });
  }

  /** One table or collection as the backup keeps it */
  private async readTable(
    session: ActiveSession,
    database: string | undefined,
    name: string
  ): Promise<{ entry: SnapshotTableEntry; read: ReadRows }> {
    const dialect = session.profile.dialect;
    if (dialect === 'mongodb') {
      const indexes = (await readMongo(session, { listIndexes: name }))
        .filter((i) => i.name !== '_id_')
        .map(({ v: _v, ns: _ns, ...index }) => index);
      const [info] = await readMongo(session, { listCollections: 1, filter: { name } });
      const read: ReadRows = async (onBatch) => {
        const collection = (session.adapter as any).client.db(session.profile.database || 'admin').collection(name);
        let batch: Record<string, any>[] = [];
        // Extended JSON of unpromoted values: every one keeps its BSON type
        for await (const doc of collection.find({}, { promoteValues: false })) {
          batch.push(BSON.EJSON.serialize(doc, { relaxed: false }));
          if (batch.length >= BACKUP_BATCH) {
            await onBatch(batch);
            batch = [];
          }
        }
        await onBatch(batch);
      };
      return { entry: { name, ddl: '', indexes, options: info?.options }, read };
    }
    if (dialect === 'postgres') return this.readPostgresTable(session, name);

    const qualified = this.qualifyTable(dialect, database, name);
    let ddl = '';
    let after: string[] | undefined;
    let triggers: SnapshotTrigger[] | undefined;
    // the server computes generated columns and refuses values for them
    let generated: string[] = [];
    let select = '*';
    if (dialect === 'sqlite') {
      const res = await session.adapter.query<any>(
        `SELECT type, sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL
         ORDER BY type, name`,
        [name]
      );
      ddl = String(res.rows.find((r) => r.type === 'table')?.sql || '');
      after = res.rows.filter((r) => r.type === 'index' || r.type === 'trigger').map((r) => String(r.sql));
      const columns = await session.adapter.query<any>(`PRAGMA table_xinfo(${qualified})`);
      generated = columns.rows.filter((c) => Number(c.hidden) > 1).map((c) => String(c.name));
    } else {
      const res = await session.adapter.query<any>(`SHOW CREATE TABLE ${qualified}`);
      ddl = String(res.rows?.[0]?.['Create Table'] || '');
      // not SHOW CREATE TRIGGER: its text can name the source database
      triggers = (
        await session.adapter.query<any>(
          `SELECT TRIGGER_NAME AS name, ACTION_TIMING AS timing, EVENT_MANIPULATION AS event,
             ACTION_STATEMENT AS body, DEFINER AS definer, SQL_MODE AS sqlMode
           FROM information_schema.TRIGGERS
           WHERE EVENT_OBJECT_SCHEMA = COALESCE(NULLIF(${formatSqlValue(database ?? '', 'mysql')}, ''), DATABASE())
             AND EVENT_OBJECT_TABLE = ${formatSqlValue(name, 'mysql')}
           ORDER BY ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER`
        )
      ).rows as SnapshotTrigger[];
      const columns = (await session.adapter.query<any>(`SHOW COLUMNS FROM ${qualified}`)).rows;
      generated = columns.filter((c) => /\b(VIRTUAL|STORED) GENERATED\b/i.test(c.Extra || '')).map((c) => String(c.Field));
      // the driver turns these into objects that cannot be written back
      const raw = columns.flatMap((c) => {
        const type = String(c.Type).toLowerCase();
        const to = type === 'json' ? 'CHAR' : /^(geometry|point|linestring|polygon|multi|geomcollection)/.test(type) ? 'BINARY' : '';
        const column = quoteIdentifier(String(c.Field), 'mysql');
        return to ? [`CAST(${column} AS ${to}) AS ${column}`] : [];
      });
      // a later item of the same name replaces the one from *
      if (raw.length) {
        const replaced = new Map(raw.map((item) => [item.slice(item.lastIndexOf(' AS ') + 4), item]));
        select = columns
          .map((c) => quoteIdentifier(String(c.Field), 'mysql'))
          .map((column) => replaced.get(column) ?? column)
          .join(', ');
      }
    }
    const read: ReadRows = (onBatch) =>
      session.adapter.streamQuery!(
        `SELECT ${select} FROM ${qualified}`,
        (rows) => {
          for (const row of rows) {
            for (const column of generated) delete row[column];
            encodeBinary(row);
          }
          return onBatch(rows);
        },
        { batchSize: BACKUP_BATCH }
      );
    return { entry: { name, ddl, after, triggers }, read };
  }

  private async readPostgresTable(session: ActiveSession, name: string): Promise<{ entry: SnapshotTableEntry; read: ReadRows }> {
    const { columns, sequenceValues, after, ...structure } = await readPostgresStructure(session, name);
    // as text: the server reads its own output back exactly, whatever the type
    const select = columns.map((c) => `${pgName(c)}::text AS ${pgName(c)}`);
    const entry = { name, after: [...(await sequenceValues()), ...after], ...structure };
    const read: ReadRows = (onBatch) =>
      session.adapter.streamQuery!(`SELECT ${select.join(', ')} FROM ${pgTable(name)}`, onBatch, { batchSize: BACKUP_BATCH });
    return { entry, read };
  }
}

function sessionIdError(sessionId: string): string {
  return sessionId || 'unknown';
}
