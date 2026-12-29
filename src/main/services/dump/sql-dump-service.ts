import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { dialog, BrowserWindow } from 'electron';
import type { DatabaseDialect } from '../../../shared/types/connection';
import type {
  SqlDumpOptions,
  SqlDumpResult,
  JobControlAction,
  JobControlResult,
} from '../../../shared/types/dump-transfer';
import { generateTableDDLDiff } from '../../../shared/ddl/table-ddl';
import type { ConnectionManager, ActiveSession } from '../connection/connection-manager';
import type { TableManager } from '../table/table-manager';
import { HistoryLogger } from '../logger/history-logger';
import { openSnapshot } from '../connection/snapshot-session';
import { readPostgresStructure, pgTable, pgName, pgText } from '../admin/postgres-table-structure';
import { readDefinitions } from '../objects/object-definitions';
import {
  quoteIdentifier,
  quoteTableName,
  formatSqlValue,
  resolveColumns,
} from '../export/result-exporter';

interface ActiveJobState {
  status: 'running' | 'paused' | 'cancelled' | 'completed';
  resumeResolvers: Array<() => void>;
}

const mysqlSchemaSql = (database: string) => `COALESCE(NULLIF(${formatSqlValue(database, 'mysql')}, ''), DATABASE())`;
const sectionTitle = (title: string) => `\n-- ----------------------------\n-- ${title}\n-- ----------------------------\n`;

/** The views of the database, named as the table list names tables */
async function listViews(session: ActiveSession, database: string): Promise<string[]> {
  const dialect = session.profile.dialect;
  const sql =
    dialect === 'sqlite'
      ? "SELECT name FROM sqlite_master WHERE type = 'view' ORDER BY name"
      : dialect === 'mysql'
        ? `SELECT TABLE_NAME AS name FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ${mysqlSchemaSql(database)} ORDER BY TABLE_NAME`
        : dialect === 'postgres'
          ? `SELECT CASE WHEN n.nspname = 'public' THEN c.relname ELSE n.nspname || '.' || c.relname END AS name
             FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind = 'v' AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_temp\_%'
               AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
             ORDER BY 1`
          : '';
  return sql ? (await session.adapter.query<any>(sql)).rows.map((r) => String(r.name)) : [];
}

/** `views` with each one after those it reads */
async function inDependencyOrder(session: ActiveSession, database: string, views: Map<string, string>): Promise<string[]> {
  const dialect = session.profile.dialect;
  const reads: { name: string; ref: string }[] = [];
  // SQLite looks a view's tables up when it is used, so any order creates them
  if (dialect === 'postgres' && views.size > 1) {
    const PG_NAME = (n: string, c: string) => `CASE WHEN ${n}.nspname = 'public' THEN ${c}.relname ELSE ${n}.nspname || '.' || ${c}.relname END`;
    const res = await session.adapter.query<any>(
      `SELECT ${PG_NAME('vn', 'v')} AS name, ${PG_NAME('rn', 'r')} AS ref
       FROM pg_catalog.pg_rewrite w
       JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_rewrite'::regclass AND d.objid = w.oid AND d.refclassid = 'pg_catalog.pg_class'::regclass
       JOIN pg_catalog.pg_class v ON v.oid = w.ev_class JOIN pg_catalog.pg_namespace vn ON vn.oid = v.relnamespace
       JOIN pg_catalog.pg_class r ON r.oid = d.refobjid JOIN pg_catalog.pg_namespace rn ON rn.oid = r.relnamespace
       WHERE v.relkind = 'v' AND r.relkind = 'v' AND r.oid <> v.oid`
    );
    reads.push(...res.rows);
  } else if (dialect === 'mysql' && views.size > 1) {
    try {
      const res = await session.adapter.query<any>(
        `SELECT VIEW_NAME AS name, TABLE_NAME AS ref FROM information_schema.VIEW_TABLE_USAGE
         WHERE VIEW_SCHEMA = ${mysqlSchemaSql(database)} AND TABLE_SCHEMA = VIEW_SCHEMA`
      );
      reads.push(...res.rows);
    } catch {
      // MariaDB and MySQL before 8.0.13: a view that reads another names it in its text
      for (const [name, ddl] of views) {
        for (const ref of views.keys()) if (ref !== name && ddl.includes(quoteIdentifier(ref, 'mysql'))) reads.push({ name, ref });
      }
    }
  }
  const ordered: string[] = [];
  const seen = new Set<string>();
  const visit = (view: string) => {
    if (seen.has(view)) return;
    seen.add(view);
    for (const r of reads) if (r.name === view && views.has(r.ref)) visit(r.ref);
    ordered.push(view);
  };
  [...views.keys()].forEach(visit);
  return ordered;
}

/**
 * The MySQL triggers of `tables`, built from information_schema as Backup does: SHOW CREATE TRIGGER can
 * name the source database. Each runs under the sql_mode it was written in.
 */
async function mysqlTriggers(session: ActiveSession, database: string, tables: string[]): Promise<string[]> {
  const res = await session.adapter.query<any>(
    `SELECT TRIGGER_NAME AS name, ACTION_TIMING AS timing, EVENT_MANIPULATION AS event, EVENT_OBJECT_TABLE AS tbl,
       ACTION_STATEMENT AS body, DEFINER AS definer, SQL_MODE AS sqlMode
     FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA = ${mysqlSchemaSql(database)}
     ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER`
  );
  const id = (name: string) => quoteIdentifier(name, 'mysql');
  return res.rows
    .filter((t) => tables.includes(t.tbl))
    .map((t) => {
      const definer = String(t.definer);
      const at = definer.lastIndexOf('@');
      return [
        'SET @OLD_SQL_MODE=@@SQL_MODE;',
        `SET SQL_MODE=${formatSqlValue(t.sqlMode ?? '', 'mysql')};`,
        'DELIMITER ;;',
        `CREATE DEFINER = ${id(definer.slice(0, at))}@${id(definer.slice(at + 1))} TRIGGER ${id(t.name)} ${t.timing} ${t.event} ON ${id(t.tbl)} FOR EACH ROW ${t.body}`,
        ';;',
        'DELIMITER ;',
        'SET SQL_MODE=@OLD_SQL_MODE;',
      ].join('\n');
    });
}

/** The functions the triggers of `relations` call, but for those of the server and of extensions */
async function pgTriggerFunctions(session: ActiveSession, relations: string[]): Promise<{ schema: string; ddl: string }[]> {
  if (relations.length === 0) return [];
  const oids = relations.map((name) => `to_regclass(${pgText(pgTable(name))})`).join(', ');
  const res = await session.adapter.query<any>(
    `SELECT n.nspname AS schema, pg_get_functiondef(p.oid) AS ddl
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.oid IN (SELECT tgfoid FROM pg_trigger WHERE tgrelid IN (${oids}) AND NOT tgisinternal)
       AND n.nspname <> 'pg_catalog'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
     ORDER BY n.nspname, p.proname`
  );
  return res.rows.map((r) => ({ schema: String(r.schema), ddl: String(r.ddl).trim() }));
}

/**
 * Streaming SQL Dump Engine (Phase 4 - Milestone 1)
 * Supports Structure Only & Structure + Data dumps, batched streaming writes to disk,
 * foreign-key guard toggling, and live Pause / Resume / Cancel job control.
 */
export class SqlDumpService {
  private readonly connectionManager: ConnectionManager;
  private readonly tableManager: TableManager;
  private readonly historyLogger: HistoryLogger;
  private readonly activeJobs = new Map<string, ActiveJobState>();

  constructor(
    connectionManager: ConnectionManager,
    tableManager: TableManager,
    historyLogger?: HistoryLogger
  ) {
    this.connectionManager = connectionManager;
    this.tableManager = tableManager;
    this.historyLogger = historyLogger || HistoryLogger.getInstance();
  }

  public controlJob(jobId: string, action: JobControlAction): JobControlResult {
    const job = this.activeJobs.get(jobId);
    if (!job || job.status === 'completed') {
      return {
        jobId,
        action,
        applied: false,
        status: job?.status,
      };
    }

    if (action === 'pause' && job.status === 'running') {
      job.status = 'paused';
      return { jobId, action, applied: true, status: 'paused' };
    }

    if (action === 'resume' && job.status === 'paused') {
      job.status = 'running';
      const resolvers = job.resumeResolvers.splice(0, job.resumeResolvers.length);
      for (const resolve of resolvers) resolve();
      return { jobId, action, applied: true, status: 'running' };
    }

    if (action === 'cancel' && job.status !== 'cancelled') {
      job.status = 'cancelled';
      const resolvers = job.resumeResolvers.splice(0, job.resumeResolvers.length);
      for (const resolve of resolvers) resolve();
      return { jobId, action, applied: true, status: 'cancelled' };
    }

    return { jobId, action, applied: false, status: job.status };
  }

  private async waitIfPausedOrCancelled(jobId: string): Promise<boolean> {
    const job = this.activeJobs.get(jobId);
    if (!job) return false;
    if (job.status === 'cancelled') return true;

    while (job.status === 'paused') {
      await new Promise<void>((resolve) => {
        job.resumeResolvers.push(resolve);
      });
    }

    return (this.activeJobs.get(jobId)?.status ?? job.status) === 'cancelled';
  }

  public async listDatabaseTables(sessionId: string, database: string): Promise<string[]> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) {
      throw new Error(`Invalid session ID: ${sessionId}`);
    }

    const dialect = session.profile.dialect;

    if (dialect === 'sqlite') {
      const res = await session.adapter.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
      );
      return res.rows.map((r) => r.name).filter(Boolean);
    }

    if (dialect === 'mysql') {
      const dbClause = database ? ` FROM ${quoteIdentifier(database, 'mysql')}` : '';
      const res = await session.adapter.query<Record<string, any>>(
        `SHOW FULL TABLES${dbClause} WHERE Table_type != 'VIEW';`
      );
      return res.rows
        .map((r) => String(Object.values(r)[0] ?? ''))
        .filter(Boolean);
    }

    if (dialect === 'postgres') {
      const res = await session.adapter.query<{ schema: string; name: string }>(
        `SELECT table_schema AS schema, table_name AS name
         FROM information_schema.tables
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
           AND table_schema NOT LIKE 'pg_toast%'
           AND table_schema NOT LIKE 'pg_temp_%'
           AND table_type = 'BASE TABLE'
         ORDER BY CASE WHEN table_schema = 'public' THEN 0 ELSE 1 END, table_schema ASC, table_name ASC;`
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

    if (dialect === 'mongodb') {
      const db = (session.adapter as any).db || (session.adapter as any).client?.db(database);
      if (db && typeof db.listCollections === 'function') {
        const cols = await db.listCollections().toArray();
        return cols.map((c: any) => c.name).filter(Boolean);
      }
      return [];
    }

    return [];
  }

  public async dumpSql(
    options: SqlDumpOptions,
    parentWindow?: BrowserWindow | null
  ): Promise<SqlDumpResult> {
    const startTime = performance.now();
    const jobId = options.jobId || crypto.randomUUID();
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);

    if (!session) {
      return {
        jobId,
        success: false,
        tableCount: 0,
        rowCount: 0,
        elapsedMs: Math.round(performance.now() - startTime),
        error: `Invalid session ID: ${options.sessionId}`,
      };
    }

    let targetPath = options.filePath;
    if (!targetPath || targetPath.trim() === '') {
      const defaultDb = options.database || session.profile.database || 'database';
      const dialogResult = await dialog.showSaveDialog(parentWindow || (undefined as any), {
        title: 'Dump SQL File',
        defaultPath: `${defaultDb}_dump.sql`,
        filters: [
          { name: 'SQL Files (*.sql)', extensions: ['sql'] },
          { name: 'All Files (*.*)', extensions: ['*'] },
        ],
      });

      if (dialogResult.canceled || !dialogResult.filePath) {
        return {
          jobId,
          success: false,
          tableCount: 0,
          rowCount: 0,
          elapsedMs: Math.round(performance.now() - startTime),
          cancelled: true,
        };
      }

      targetPath = dialogResult.filePath;
    }

    const jobState: ActiveJobState = { status: 'running', resumeResolvers: [] };
    this.activeJobs.set(jobId, jobState);

    const dialect: DatabaseDialect = session.profile.dialect;
    const database = options.database || session.profile.database || '';
    const batchSize = Math.max(1, options.batchSize || 500);
    const includeDropTable = options.includeDropTable !== false;
    const disableForeignKeyChecks = options.disableForeignKeyChecks !== false;
    const completeInsert = options.completeInsert !== false;

    let fileHandle: fs.promises.FileHandle | null = null;
    let processedTables = 0;
    let totalRows = 0;
    let errorCount = 0;
    let closeRowSession: (() => Promise<void>) | undefined;

    try {
      // Rows are read on a connection of their own, in one snapshot, so a child row is never saved
      // without its parent
      const snapshot = await openSnapshot(this.connectionManager, session, options.sessionId, database);
      const rowSession = snapshot.session;
      closeRowSession = snapshot.close;
      const dumpDir = path.dirname(targetPath);
      if (dumpDir && !fs.existsSync(dumpDir)) {
        await fs.promises.mkdir(dumpDir, { recursive: true });
      }
      fileHandle = await fs.promises.open(targetPath, 'w');

      // PostgreSQL reads structure on the same connection, its search_path empty
      const catalog = dialect === 'postgres' ? rowSession : undefined;
      // written after every table has its rows: indexes, then sequence positions, then foreign keys
      const later = { after: [] as string[], sequences: [] as string[], foreignKeys: [] as string[] };
      const written = new Set<string>();

      // What is picked may hold views as well as tables; with nothing picked it is all of both
      const allViews = await listViews(rowSession, database);
      const picked =
        options.tables && options.tables.length > 0
          ? options.tables
          : [...(await this.listDatabaseTables(options.sessionId, database)), ...allViews];
      const tables = picked.filter((name) => !allViews.includes(name));

      // Read before anything is written: a view this account may not read fails the dump
      const definitions = new Map<string, string>();
      for (const name of picked.filter((n) => allViews.includes(n))) {
        try {
          const [found] = await readDefinitions(rowSession, 'view', name, dialect === 'mysql' ? database : undefined);
          if (!found) throw new Error('it is no longer there');
          definitions.set(name, found.ddl.trim().replace(/;$/, ''));
        } catch (err: any) {
          throw new Error(`View ${name} could not be read: ${err?.message || err}`);
        }
      }
      const views = await inDependencyOrder(rowSession, database, definitions);
      const pgTriggers: string[] = [];

      const headerLines = [
        '-- UnwallDB SQL Dump',
        `-- Dialect: ${dialect}`,
        `-- Database: ${database || '(default)'}`,
        `-- Mode: ${options.mode}`,
        `-- Generated: ${new Date().toISOString()}`,
        '',
      ];

      if (disableForeignKeyChecks) {
        headerLines.push(this.getForeignKeyToggleSql(dialect, false));
        headerLines.push('');
      }

      // As mysqldump does: rows are read in UTC and the script restores them in UTC
      if (dialect === 'mysql') {
        headerLines.push('SET @OLD_TIME_ZONE=@@TIME_ZONE;', "SET TIME_ZONE='+00:00';", '');
      }

      await fileHandle.write(headerLines.join('\n'), null, 'utf8');

      // Views go before the tables they read, those that read others first
      if (includeDropTable && views.length > 0) {
        const names = [...views].reverse().map((v) => (catalog ? pgTable(v) : quoteTableName(v, dialect)));
        const drops = catalog ? [names.join(', ')] : names;
        await fileHandle.write(`\n${drops.map((v) => `DROP VIEW IF EXISTS ${v};\n`).join('')}`, null, 'utf8');
      }

      // One statement, so tables that reference each other can go. No CASCADE: whatever else depends
      // on them stays, and the server says so
      if (catalog && includeDropTable && tables.length > 0) {
        await fileHandle.write(`\nDROP TABLE IF EXISTS ${tables.map(pgTable).join(', ')};\n`, null, 'utf8');
      }

      for (const table of tables) {
        if (await this.waitIfPausedOrCancelled(jobId)) {
          return await this.buildCancelledResult(jobId, fileHandle, targetPath, processedTables, totalRows, startTime);
        }

        options.onProgress?.({
          jobId,
          currentTable: table,
          processedTables,
          totalTables: tables.length,
          transferredRows: totalRows,
          errors: errorCount,
          elapsedMs: Math.round(performance.now() - startTime),
        });

        const quotedTable = catalog ? pgTable(table) : quoteTableName(table, dialect);
        const sectionHeader = `\n-- ----------------------------\n-- Table structure for ${table}\n-- ----------------------------\n`;
        await fileHandle.write(sectionHeader, null, 'utf8');

        if (includeDropTable && !catalog) {
          await fileHandle.write(`DROP TABLE IF EXISTS ${quotedTable};\n`, null, 'utf8');
        }

        const schema = await this.tableManager.getTableSchema(options.sessionId, database, table);
        // MySQL states its own table best; a view listed by hand has no 'Create Table'
        let createSql: string | undefined;
        if (dialect === 'mysql') {
          const ref = database && !table.includes('.') ? `${database}.${table}` : table;
          // on the UTC connection, so TIMESTAMP defaults match the script's time zone
          const res = await rowSession.adapter.query<Record<string, any>>(`SHOW CREATE TABLE ${quoteTableName(ref, dialect)};`);
          const shown = res.rows?.[0]?.['Create Table'];
          if (shown) createSql = `${shown};`;
        }
        const structure = catalog ? await readPostgresStructure(catalog, table) : undefined;
        if (structure) {
          // schemas, types and sequences several tables share are written once
          const before = structure.before.filter((sql) => !written.has(sql));
          before.forEach((sql) => written.add(sql));
          createSql = [...before, structure.ddl].map((sql) => `${sql};`).join('\n');
          later.after.push(...structure.after);
          later.foreignKeys.push(...structure.foreignKeys);
          pgTriggers.push(...structure.triggers.flatMap((t) => t.sql));
        }
        createSql ??= generateTableDDLDiff(dialect, null, schema).sql;
        if (createSql) {
          await fileHandle.write(`${createSql}\n`, null, 'utf8');
        }

        if (options.mode === 'structure_and_data') {
          // the server computes generated columns and refuses values for them
          const generated = new Set(schema.columns.filter((c) => c.generated).map((c) => c.name));
          const colNames = schema.columns.map((c) => c.name).filter((name) => !generated.has(name));
          // (the PostgreSQL name is schema-qualified: the search_path is empty)
          const selectTarget =
            database && dialect === 'mysql' && !table.includes('.')
              ? quoteTableName(`${database}.${table}`, dialect)
              : quotedTable;

          await fileHandle.write(
            `\n-- ----------------------------\n-- Records of ${table}\n-- ----------------------------\n`,
            null,
            'utf8'
          );

          const out = fileHandle;
          try {
            // one statement read through a cursor: no paging, so no row is skipped or repeated
            await rowSession.adapter.streamQuery!(`SELECT * FROM ${selectTarget}`, async (chunkRows) => {
              if (chunkRows.length === 0) return;
              if (await this.waitIfPausedOrCancelled(jobId)) throw new Error('Dump cancelled');

              const activeCols =
                colNames.length > 0 ? colNames : resolveColumns({ format: 'sql', rows: chunkRows });

              if (activeCols.length > 0) {
                const colListSql = activeCols.map((c) => quoteIdentifier(c, dialect)).join(', ');
                // the saved ids of a GENERATED ALWAYS identity column are refused without this
                const overriding = structure?.identity ? ' OVERRIDING SYSTEM VALUE' : '';
                const insertPrefix = completeInsert || generated.size > 0
                  ? `INSERT INTO ${quotedTable} (${colListSql})${overriding} VALUES\n`
                  : `INSERT INTO ${quotedTable}${overriding} VALUES\n`;

                const valueLines = chunkRows.map((row) => {
                  const vals = activeCols.map((c) => formatSqlValue(row?.[c], dialect));
                  return `  (${vals.join(', ')})`;
                });

                await out.write(`${insertPrefix}${valueLines.join(',\n')};\n`, null, 'utf8');
              }

              totalRows += chunkRows.length;

              options.onProgress?.({
                jobId,
                currentTable: table,
                processedTables,
                totalTables: tables.length,
                transferredRows: totalRows,
                errors: errorCount,
                elapsedMs: Math.round(performance.now() - startTime),
              });
            }, { batchSize });
          } catch (err) {
            if (jobState.status !== 'cancelled') throw err;
            return await this.buildCancelledResult(jobId, fileHandle, targetPath, processedTables, totalRows, startTime);
          }
          // read after the rows: sequences are not part of the snapshot
          if (structure) later.sequences.push(...(await structure.sequenceValues()));
        }

        processedTables++;
        options.onProgress?.({
          jobId,
          currentTable: table,
          processedTables,
          totalTables: tables.length,
          transferredRows: totalRows,
          errors: errorCount,
          elapsedMs: Math.round(performance.now() - startTime),
        });
      }

      const deferred = [...later.after, ...later.sequences, ...later.foreignKeys];
      if (deferred.length > 0) {
        const lines = deferred.map((sql) => `${sql};\n`).join('');
        await fileHandle.write(`\n-- ----------------------------\n-- Indexes, sequences and foreign keys\n-- ----------------------------\n${lines}`, null, 'utf8');
      }

      // Views once every table is there, then triggers: loading the rows must not fire them
      if (views.length > 0) {
        let text = sectionTitle('Views');
        for (const view of views) {
          if (catalog && view.includes('.')) {
            const schema = `CREATE SCHEMA IF NOT EXISTS ${pgName(view.slice(0, view.indexOf('.')))}`;
            if (!written.has(schema)) text += `${schema};\n`;
            written.add(schema);
          }
          // on its own line: an SQLite view's text may end in a comment
          text += `${definitions.get(view)}\n;\n`;
        }
        await fileHandle.write(text, null, 'utf8');
      }

      let triggers: string[] = [];
      if (catalog) {
        for (const view of views) {
          pgTriggers.push(...(await readPostgresStructure(catalog, view)).triggers.flatMap((t) => t.sql));
        }
        for (const fn of await pgTriggerFunctions(catalog, [...tables, ...views])) {
          const schema = `CREATE SCHEMA IF NOT EXISTS ${pgName(fn.schema)}`;
          if (fn.schema !== 'public' && !written.has(schema)) triggers.push(`${schema};`);
          written.add(schema);
          triggers.push(`${fn.ddl};`);
        }
        triggers.push(...pgTriggers.map((sql) => `${sql};`));
      } else if (dialect === 'mysql') {
        triggers = await mysqlTriggers(rowSession, database, tables);
      } else if (dialect === 'sqlite') {
        const res = await rowSession.adapter.query<any>(
          "SELECT tbl_name AS tbl, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL ORDER BY rowid"
        );
        const dumped = new Set([...tables, ...views].map((n) => n.toLowerCase()));
        triggers = res.rows.filter((t) => dumped.has(String(t.tbl).toLowerCase())).map((t) => `${t.sql};`);
      }
      if (triggers.length > 0) {
        await fileHandle.write(`${sectionTitle('Triggers')}${triggers.join('\n')}\n`, null, 'utf8');
      }

      if (disableForeignKeyChecks) {
        await fileHandle.write(`\n${this.getForeignKeyToggleSql(dialect, true)}\n`, null, 'utf8');
      }
      if (dialect === 'mysql') {
        await fileHandle.write('SET TIME_ZONE=@OLD_TIME_ZONE;\n', null, 'utf8');
      }
      await fileHandle.write('-- Dump completed\n', null, 'utf8');

      await fileHandle.close();
      fileHandle = null;

      const stat = await fs.promises.stat(targetPath);
      const elapsedMs = Math.round(performance.now() - startTime);
      jobState.status = 'completed';

      await this.historyLogger.append({
        action: 'SQL_DUMP',
        database: database || session.profile.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'SUCCESS',
        executionTimeMs: elapsedMs,
        sqlOrCommand: `DUMP ${tables.length} table(s), ${totalRows} row(s) -> ${path.basename(targetPath)}`,
      });

      return {
        jobId,
        success: true,
        filePath: targetPath,
        tableCount: processedTables,
        rowCount: totalRows,
        fileSizeBytes: stat.size,
        elapsedMs,
      };
    } catch (err: any) {
      errorCount++;
      const elapsedMs = Math.round(performance.now() - startTime);
      if (fileHandle) {
        try {
          await fileHandle.close();
        } catch {}
        fileHandle = null;
      }

      await this.historyLogger.append({
        action: 'SQL_DUMP',
        database: database || session.profile.database || '',
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'operator',
        dialect,
        status: 'ERROR',
        executionTimeMs: elapsedMs,
        sqlOrCommand: `DUMP ${database} -> ${targetPath}`,
        errorMessage: err?.message || String(err),
      });

      return {
        jobId,
        success: false,
        filePath: targetPath,
        tableCount: processedTables,
        rowCount: totalRows,
        elapsedMs,
        error: err?.message || String(err),
      };
    } finally {
      await closeRowSession?.();
      if (fileHandle) {
        try {
          await fileHandle.close();
        } catch {}
      }
      if (this.activeJobs.get(jobId)?.status !== 'cancelled') {
        this.activeJobs.delete(jobId);
      }
    }
  }

  private async buildCancelledResult(
    jobId: string,
    fileHandle: fs.promises.FileHandle,
    targetPath: string,
    processedTables: number,
    totalRows: number,
    startTime: number
  ): Promise<SqlDumpResult> {
    try {
      await fileHandle.close();
    } catch {}
    return {
      jobId,
      success: false,
      filePath: targetPath,
      tableCount: processedTables,
      rowCount: totalRows,
      elapsedMs: Math.round(performance.now() - startTime),
      cancelled: true,
      error: 'Dump job cancelled by user',
    };
  }

  private getForeignKeyToggleSql(dialect: DatabaseDialect, enable: boolean): string {
    if (dialect === 'sqlite') {
      return `PRAGMA foreign_keys = ${enable ? 'ON' : 'OFF'};`;
    }
    if (dialect === 'postgres') {
      return `SET session_replication_role = '${enable ? 'origin' : 'replica'}';`;
    }
    return `SET FOREIGN_KEY_CHECKS = ${enable ? 1 : 0};`;
  }
}
