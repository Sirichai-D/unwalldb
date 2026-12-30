import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DatabaseDialect } from '@shared/types/connection';
import type {
  CreateDatabaseOptions,
  DDLPreviewResult,
  ExecutionResult,
} from '@shared/types/database';
import { DIALECT_CHARSET_COLLATIONS } from '@shared/constants/charsets';
import { ConnectionManager } from '../connection/connection-manager';
import { HistoryLogger } from '../logger/history-logger';
import { generateMySQLCreateDDL } from './ddl-generators/mysql-ddl';
import { generatePostgresCreateDDL } from './ddl-generators/postgres-ddl';
import { generateSQLiteCreateDDL } from './ddl-generators/sqlite-ddl';
import { generateMongoCreateDDL } from './ddl-generators/mongo-ddl';
import { translateDDLError } from './error-recovery';
import { readOnlyError } from '../connection/read-only-guard';

export class DatabaseManager {
  private readonly connectionManager: ConnectionManager;
  private readonly historyLogger: HistoryLogger;

  constructor(connectionManager: ConnectionManager, historyLogger?: HistoryLogger) {
    this.connectionManager = connectionManager;
    this.historyLogger = historyLogger || new HistoryLogger();
  }

  public async generateCreateDDL(
    dialect: DatabaseDialect,
    options: CreateDatabaseOptions
  ): Promise<DDLPreviewResult> {
    switch (dialect) {
      case 'mysql':
        return generateMySQLCreateDDL(options);
      case 'postgres':
        return generatePostgresCreateDDL(options);
      case 'sqlite':
        return generateSQLiteCreateDDL(options);
      case 'mongodb':
        return generateMongoCreateDDL(options);
      default:
        return {
          sql: '',
          dialect,
          isValid: false,
          validationErrors: [`Unsupported dialect: ${dialect}`],
        };
    }
  }

  public async getCharsetCollations(dialect: DatabaseDialect): Promise<Record<string, string[]>> {
    return DIALECT_CHARSET_COLLATIONS[dialect] || {};
  }

  public async createDatabase(
    sessionId: string,
    options: CreateDatabaseOptions
  ): Promise<ExecutionResult> {
    const session = this.connectionManager.getSession(sessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }
    // Checked here: SQLite and MongoDB create through their own handles, not the adapter
    if (session.profile.readOnly === true) {
      return { success: false, error: readOnlyError('creating a database is disabled').message };
    }

    const preview = await this.generateCreateDDL(session.profile.dialect, options);
    if (!preview.isValid) {
      return {
        success: false,
        error: preview.validationErrors?.join('; ') || 'Invalid DDL configuration',
      };
    }

    // Pre-execution existence check
    if (session.databases.includes(options.name)) {
      const errTranslation = translateDDLError(
        { code: session.profile.dialect === 'mysql' ? 1007 : '42P04', message: 'database exists' },
        session.profile.dialect,
        options.name
      );
      return {
        success: false,
        error: `Database '${options.name}' already exists`,
        errorCode: errTranslation.errorCode,
      };
    }

    const startTime = performance.now();
    try {
      if (session.profile.dialect === 'sqlite') {
        // Handle SQLite file creation / initialization
        if (options.filePath && options.filePath !== ':memory:') {
          const resolved = path.resolve(options.filePath);
          const dir = path.dirname(resolved);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          const dbSync = new DatabaseSync(resolved);
          dbSync.exec(`PRAGMA page_size = ${options.pageSize || 4096};`);
          dbSync.exec(`PRAGMA journal_mode = ${options.journalMode || 'DELETE'};`);
          dbSync.exec('PRAGMA synchronous = NORMAL;');
          dbSync.close();
        }
      } else if (session.profile.dialect === 'mongodb') {
        const client = (session.adapter as any).client;
        if (!client) {
          // If adapter doesn't expose raw client, query command
          await session.adapter.query(preview.sql);
        } else {
          const db = client.db(options.name);
          const colName = options.initialCollection || 'default_collection';
          const colOpts: any = {};
          if (options.isCapped) {
            colOpts.capped = true;
            if (options.maxSizeBytes) colOpts.size = options.maxSizeBytes;
            if (options.maxDocuments) colOpts.max = options.maxDocuments;
          }
          await db.createCollection(colName, Object.keys(colOpts).length > 0 ? colOpts : undefined);
        }
      } else {
        // MySQL and PostgreSQL execution
        await session.adapter.query(preview.sql);
      }

      // Update session databases list
      if (!session.databases.includes(options.name)) {
        session.databases.push(options.name);
      }

      const executionTimeMs = Math.round(performance.now() - startTime);

      this.historyLogger.append({
        action: 'CREATE_DATABASE',
        database: options.name,
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'default',
        status: 'SUCCESS',
        details: `Created database '${options.name}' on ${session.profile.dialect}. Time: ${executionTimeMs}ms`,
        executionTimeMs,
        durationMs: executionTimeMs,
        dialect: session.profile.dialect,
        sqlOrCommand: preview.sql,
      });

      return {
        success: true,
        affectedRows: 1,
        executionTimeMs,
        message: `Database '${options.name}' created successfully.`,
      };
    } catch (err: any) {
      const translated = translateDDLError(err, session.profile.dialect, options.name);

      this.historyLogger.append({
        action: 'CREATE_DATABASE',
        database: options.name,
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'default',
        status: 'FAILED',
        details: translated.userMessage,
        errorMessage: translated.userMessage,
        dialect: session.profile.dialect,
        sqlOrCommand: preview.sql,
      });

      return {
        success: false,
        error: translated.userMessage,
        errorCode: translated.errorCode,
      };
    }
  }

  public async dropDatabase(
    sessionId: string,
    databaseName: string,
    force?: boolean
  ): Promise<ExecutionResult> {
    const session = this.connectionManager.getSession(sessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }
    if (session.profile.readOnly === true) {
      return { success: false, error: readOnlyError('dropping a database is disabled').message };
    }

    const systemDbs = [
      'information_schema',
      'mysql',
      'performance_schema',
      'sys',
      'postgres',
      'admin',
      'local',
      'config',
    ];
    if (systemDbs.includes(databaseName) && !force) {
      return {
        success: false,
        error: `Cannot drop protected system database '${databaseName}' without force option`,
        errorCode: 'PROTECTED_SYSTEM_DATABASE',
      };
    }

    const idx = session.databases.indexOf(databaseName);
    if (idx === -1) {
      const errorCode = session.profile.dialect === 'mysql' ? 1008 : '3D000';
      return {
        success: false,
        error: `Database '${databaseName}' does not exist`,
        errorCode,
      };
    }

    const startTime = performance.now();
    try {
      // PostgreSQL will not drop a database this app still has a connection open to
      await (session.adapter as any).releaseDatabase?.(databaseName);
      if (session.profile.dialect === 'mongodb') {
        const client = (session.adapter as any).client;
        if (client) {
          await client.db(databaseName).dropDatabase();
        } else {
          await session.adapter.query(`drop database ${databaseName}`);
        }
      } else if (session.profile.dialect === 'sqlite') {
        await session.adapter.query(`DETACH DATABASE "${databaseName}";`);
      } else if (session.profile.dialect === 'postgres') {
        const sql = force
          ? `DROP DATABASE "${databaseName}" WITH (FORCE);`
          : `DROP DATABASE "${databaseName}";`;
        await session.adapter.query(sql);
      } else {
        await session.adapter.query(`DROP DATABASE \`${databaseName}\`;`);
      }

      session.databases.splice(idx, 1);
      const executionTimeMs = Math.round(performance.now() - startTime);

      this.historyLogger.append({
        action: 'DROP_DATABASE',
        database: databaseName,
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'default',
        status: 'SUCCESS',
        details: `Dropped database '${databaseName}'. Time: ${executionTimeMs}ms`,
        executionTimeMs,
        durationMs: executionTimeMs,
        dialect: session.profile.dialect,
      });

      return {
        success: true,
        affectedRows: 1,
        executionTimeMs,
        message: `Database '${databaseName}' dropped successfully.`,
      };
    } catch (err: any) {
      const translated = translateDDLError(err, session.profile.dialect, databaseName);

      this.historyLogger.append({
        action: 'DROP_DATABASE',
        database: databaseName,
        environment: session.profile.environment || 'development',
        user: session.profile.username || 'default',
        status: 'FAILED',
        details: translated.userMessage,
        errorMessage: translated.userMessage,
        dialect: session.profile.dialect,
      });

      return {
        success: false,
        error: translated.userMessage,
        errorCode: translated.errorCode,
      };
    }
  }

  public async attachDatabase(
    sessionId: string,
    filePath: string,
    alias: string
  ): Promise<ExecutionResult> {
    const session = this.connectionManager.getSession(sessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }

    if (session.profile.dialect !== 'sqlite') {
      return { success: false, error: 'ATTACH DATABASE is only supported on SQLite' };
    }

    if (session.databases.includes(alias)) {
      return { success: false, error: `Database alias '${alias}' is already attached` };
    }

    const normalizedPath = filePath.replace(/\\/g, '/');
    try {
      const escapedPath = normalizedPath.replace(/'/g, "''");
      const escapedAlias = alias.replace(/"/g, '""');
      await session.adapter.query(`ATTACH DATABASE '${escapedPath}' AS "${escapedAlias}";`);
      session.databases.push(alias);

      this.historyLogger.append({
        action: 'ATTACH_DATABASE',
        database: alias,
        environment: session.profile.environment || 'development',
        user: 'local',
        status: 'SUCCESS',
        details: `Attached '${normalizedPath}' as alias '${alias}'`,
        durationMs: 0,
        dialect: 'sqlite',
      });

      return {
        success: true,
        message: `Database '${filePath}' attached as '${alias}'.`,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err.message || 'Failed to attach database',
      };
    }
  }
}
