// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { TableManager } from '../../src/main/services/table/table-manager';
import { generatePostgresCreate, generatePostgresAlter } from '../../src/shared/ddl/postgres-table-ddl';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: TableManager Service Suite', () => {
  const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_table_logs');
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let tableManager: TableManager;
  let sessionId: string;

  beforeEach(async () => {
    if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ logDirectory: testLogsDir, logFileName: 'LogHistory.txt' });
    tableManager = new TableManager(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'sqlite-table-prof',
      name: 'SQLite Table Test',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.saveProfile(profile);
    const connResult = await connectionManager.connect(profile.id);
    sessionId = connResult.sessionId;

    const session = connectionManager.getSession(sessionId)!;

    // Seed standard table with single PK
    await session.adapter.query(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT,
        age INTEGER,
        status TEXT NOT NULL
      );
    `);

    await session.adapter.query(`
      INSERT INTO users (id, name, email, age, status) VALUES
      (1, 'Alice Smith', 'alice@example.com', 25, 'active'),
      (2, 'Bob Jones', 'bob@example.com', 30, 'inactive'),
      (3, 'Charlie Brown', NULL, 35, 'active'),
      (4, 'Diana Prince', 'diana@example.com', NULL, 'pending'),
      (5, 'Evan Wright', 'evan@example.com', 40, 'active');
    `);

    // Seed composite PK table
    await session.adapter.query(`
      CREATE TABLE tenant_members (
        tenant_id INTEGER,
        user_id INTEGER,
        role TEXT NOT NULL,
        PRIMARY KEY (tenant_id, user_id)
      );
    `);

    await session.adapter.query(`
      INSERT INTO tenant_members (tenant_id, user_id, role) VALUES
      (10, 101, 'admin'),
      (10, 102, 'member'),
      (20, 201, 'owner');
    `);

    // Seed table without Primary Key
    await session.adapter.query(`
      CREATE TABLE audit_logs (
        event TEXT,
        level TEXT,
        payload TEXT
      );
    `);

    await session.adapter.query(`
      INSERT INTO audit_logs (event, level, payload) VALUES
      ('login', 'info', 'User 1 logged in'),
      ('logout', 'info', NULL);
    `);
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe('getTableColumns', () => {
    it('accurately resolves single primary key metadata in SQLite', async () => {
      const meta = await tableManager.getTableColumns(sessionId, '', 'users');
      expect(meta.primaryKeys).toEqual(['id']);
      expect(meta.columns.length).toBe(5);

      const idCol = meta.columns.find((c) => c.name === 'id')!;
      expect(idCol.isPrimaryKey).toBe(true);
      expect(idCol.nullable).toBe(false);

      const emailCol = meta.columns.find((c) => c.name === 'email')!;
      expect(emailCol.isPrimaryKey).toBe(false);
      expect(emailCol.nullable).toBe(true);
    });

    it('accurately resolves composite primary key metadata', async () => {
      const meta = await tableManager.getTableColumns(sessionId, '', 'tenant_members');
      expect(meta.primaryKeys).toEqual(['tenant_id', 'user_id']);
      expect(meta.columns.find((c) => c.name === 'tenant_id')?.isPrimaryKey).toBe(true);
      expect(meta.columns.find((c) => c.name === 'user_id')?.isPrimaryKey).toBe(true);
      expect(meta.columns.find((c) => c.name === 'role')?.isPrimaryKey).toBe(false);
    });

    it('reports empty primaryKeys for tables without PK', async () => {
      const meta = await tableManager.getTableColumns(sessionId, '', 'audit_logs');
      expect(meta.primaryKeys).toEqual([]);
      expect(meta.columns.length).toBe(3);
    });
  });

  describe('queryTableData', () => {
    it('fetches paged data with limit and offset', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        page: 2,
        limit: 2,
      });

      expect(res.totalRowCount).toBe(5);
      expect(res.rows.length).toBe(2);
      expect(res.page).toBe(2);
      expect(res.limit).toBe(2);
      expect(res.rows[0].id).toBe(3);
      expect(res.rows[1].id).toBe(4);
    });

    it('sorts multi-column records with ORDER BY', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        orderBy: [{ column: 'status', direction: 'ASC' }, { column: 'age', direction: 'DESC' }],
      });

      expect(res.rows[0].status).toBe('active');
      expect(res.rows[0].name).toBe('Evan Wright'); // age 40
      expect(res.rows[1].name).toBe('Charlie Brown'); // age 35
      expect(res.rows[2].name).toBe('Alice Smith'); // age 25
    });

    it('evaluates comparison filters (=, !=, >=, <=)', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [
          { column: 'age', operator: '>=', value: 30 },
          { column: 'status', operator: '=', value: 'active' },
        ],
      });

      expect(res.rows.length).toBe(2);
      expect(res.rows.map((r) => r.name)).toEqual(['Charlie Brown', 'Evan Wright']);
      expect(res.totalRowCount).toBe(2);
    });

    it('evaluates LIKE and IN filters', async () => {
      const resLike = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'email', operator: 'LIKE', value: '%example.com' }],
      });
      expect(resLike.rows.length).toBe(4);

      const resIn = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'id', operator: 'IN', value: [1, 3, 5] }],
      });
      expect(resIn.rows.length).toBe(3);
      expect(resIn.rows.map((r) => r.id)).toEqual([1, 3, 5]);
    });

    it('evaluates IS NULL and IS NOT NULL filters', async () => {
      const resNull = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'email', operator: 'IS NULL' }],
      });
      expect(resNull.rows.length).toBe(1);
      expect(resNull.rows[0].name).toBe('Charlie Brown');

      const resNotNull = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'email', operator: 'IS NOT NULL' }],
      });
      expect(resNotNull.rows.length).toBe(4);
    });

    it('searches across all text columns with searchQuery', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        searchQuery: 'Prince',
      });
      expect(res.rows.length).toBe(1);
      expect(res.rows[0].name).toBe('Diana Prince');
    });
  });

  describe('updateTableRow', () => {
    it('generates partial UPDATE targeting strictly modified columns on single PK', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'users',
        primaryKeyValues: { id: 1 },
        changes: { age: 26, status: 'verified' },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);
      expect(res.sqlExecuted).toContain('SET "age" = ?, "status" = ? WHERE "id" = ?');

      // Verify row in database
      const verifyRes = await connectionManager.getSession(sessionId)!.adapter.query('SELECT * FROM users WHERE id = 1;');
      expect(verifyRes.rows[0].age).toBe(26);
      expect(verifyRes.rows[0].status).toBe('verified');
      expect(verifyRes.rows[0].name).toBe('Alice Smith'); // untouched
    });

    it('generates composite PK WHERE clauses correctly', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'tenant_members',
        primaryKeyValues: { tenant_id: 10, user_id: 102 },
        changes: { role: 'lead' },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);
      expect(res.sqlExecuted).toContain('WHERE "tenant_id" = ? AND "user_id" = ?');

      const verifyRes = await connectionManager
        .getSession(sessionId)!
        .adapter.query('SELECT * FROM tenant_members WHERE tenant_id = 10 AND user_id = 102;');
      expect(verifyRes.rows[0].role).toBe('lead');
    });

    it('uses fallback full-row matching when table has no primary key', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'audit_logs',
        primaryKeyValues: {},
        changes: { payload: 'Logout recorded' },
        oldValues: { event: 'logout', level: 'info', payload: null },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);
      expect(res.sqlExecuted).toContain('"payload" IS NULL');

      const verifyRes = await connectionManager
        .getSession(sessionId)!
        .adapter.query("SELECT * FROM audit_logs WHERE event = 'logout';");
      expect(verifyRes.rows[0].payload).toBe('Logout recorded');
    });

    it('returns success with 0 affected rows when changes map is empty', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'users',
        primaryKeyValues: { id: 1 },
        changes: {},
      });
      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(0);
      expect(res.sqlExecuted).toBe('');
    });
  });

  describe('insertTableRow and deleteTableRows', () => {
    it('inserts a single row and returns insertId', async () => {
      const res = await tableManager.insertTableRow(sessionId, '', 'users', {
        id: 6,
        name: 'Fiona Apple',
        email: 'fiona@example.com',
        age: 28,
        status: 'active',
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);

      const check = await connectionManager.getSession(sessionId)!.adapter.query('SELECT * FROM users WHERE id = 6;');
      expect(check.rows[0].name).toBe('Fiona Apple');
    });

    it('deletes rows by single PK batch', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'users', [{ id: 2 }, { id: 4 }]);
      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(2);

      const countRes = await connectionManager.getSession(sessionId)!.adapter.query('SELECT COUNT(*) AS total FROM users;');
      expect(countRes.rows[0].total).toBe(3);
    });

    it('deletes rows by composite PK batch', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'tenant_members', [
        { tenant_id: 10, user_id: 101 },
      ]);
      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);

      const countRes = await connectionManager
        .getSession(sessionId)!
        .adapter.query('SELECT COUNT(*) AS total FROM tenant_members;');
      expect(countRes.rows[0].total).toBe(2);
    });
  });

  describe('getTableStats', () => {
    it('computes accurate column profiling statistics', async () => {
      const stats = await tableManager.getTableStats(sessionId, '', 'users');
      expect(stats.totalRows).toBe(5);

      const emailStat = stats.columnStats['email'];
      expect(emailStat.nullCount).toBe(1); // Charlie has null email
      expect(emailStat.nullPercentage).toBe(20);
      expect(emailStat.uniqueCount).toBe(4);

      const ageStat = stats.columnStats['age'];
      expect(ageStat.nullCount).toBe(1); // Diana has null age
      expect(ageStat.nullPercentage).toBe(20);
      expect(ageStat.min).toBe(25);
      expect(ageStat.max).toBe(40);
      expect(ageStat.sum).toBe(130); // 25 + 30 + 35 + 40
      expect(ageStat.avg).toBe(32.5);
    });
  });

  describe('History Logging Integration', () => {
    it('appends executed queries to LogHistory.txt', async () => {
      await tableManager.queryTableData({ sessionId, database: '', table: 'users' });
      await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'users',
        primaryKeyValues: { id: 1 },
        changes: { status: 'logged' },
      });

      // Allow async file write queue to drain
      await new Promise((resolve) => setTimeout(resolve, 80));

      const logPath = historyLogger.getLogFilePath();
      expect(fs.existsSync(logPath)).toBe(true);
      const logContent = fs.readFileSync(logPath, 'utf8');
      expect(logContent).toContain('TABLE_QUERY');
      expect(logContent).toContain('TABLE_UPDATE');
    });
  });

  describe('Quick Table Operations: duplicateTable', () => {
    it('duplicates table structure only with 0 rows', async () => {
      const res = await tableManager.duplicateTable({
        sessionId,
        database: '',
        table: 'users',
        targetTable: 'users_schema_clone',
        mode: 'structure_only',
      });

      expect(res.success).toBe(true);
      expect(res.sqlExecuted).toContain('CREATE TABLE "users_schema_clone"');

      const countRes = await connectionManager
        .getSession(sessionId)!
        .adapter.query<{ total: number }>('SELECT COUNT(*) AS total FROM users_schema_clone;');
      expect(countRes.rows[0].total).toBe(0);

      // Verify columns match
      const cols = await tableManager.getTableColumns(sessionId, '', 'users_schema_clone');
      expect(cols.columns.map((c) => c.name)).toEqual(['id', 'name', 'email', 'age', 'status']);
      expect(cols.primaryKeys).toEqual(['id']);
    });

    it('duplicates table structure and data', async () => {
      const res = await tableManager.duplicateTable({
        sessionId,
        database: '',
        table: 'users',
        targetTable: 'users_full_clone',
        mode: 'structure_and_data',
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(5);

      const countRes = await connectionManager
        .getSession(sessionId)!
        .adapter.query<{ total: number }>('SELECT COUNT(*) AS total FROM users_full_clone;');
      expect(countRes.rows[0].total).toBe(5);
    });

    it('rejects duplicate when targetTable equals sourceTable', async () => {
      const res = await tableManager.duplicateTable({
        sessionId,
        database: '',
        table: 'users',
        targetTable: 'users',
        mode: 'structure_only',
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain('Target table name cannot be identical');
    });

    it('fails gracefully when source table does not exist', async () => {
      const res = await tableManager.duplicateTable({
        sessionId,
        database: '',
        table: 'nonexistent_table',
        targetTable: 'clone_target',
        mode: 'structure_only',
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain('not found');
    });
  });

  describe('Quick Table Operations: truncateTable', () => {
    it('truncates all rows from table', async () => {
      await tableManager.duplicateTable({
        sessionId,
        database: '',
        table: 'users',
        targetTable: 'users_to_truncate',
        mode: 'structure_and_data',
      });

      const res = await tableManager.truncateTable({
        sessionId,
        database: '',
        table: 'users_to_truncate',
      });

      expect(res.success).toBe(true);
      expect(res.sqlExecuted).toContain('DELETE FROM "users_to_truncate"');

      const countRes = await connectionManager
        .getSession(sessionId)!
        .adapter.query<{ total: number }>('SELECT COUNT(*) AS total FROM users_to_truncate;');
      expect(countRes.rows[0].total).toBe(0);
    });

    it('truncates with bypassForeignKeyChecks and resets sqlite_sequence', async () => {
      const session = connectionManager.getSession(sessionId)!;
      await session.adapter.query(`
        CREATE TABLE auto_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT
        );
      `);
      await session.adapter.query(`INSERT INTO auto_items (name) VALUES ('Item A'), ('Item B');`);

      const res = await tableManager.truncateTable({
        sessionId,
        database: '',
        table: 'auto_items',
        bypassForeignKeyChecks: true,
      });

      expect(res.success).toBe(true);
      expect(res.sqlExecuted).toContain('PRAGMA foreign_keys = OFF');
      expect(res.sqlExecuted).toContain('PRAGMA foreign_keys = ON');

      const countRes = await session.adapter.query<{ total: number }>('SELECT COUNT(*) AS total FROM auto_items;');
      expect(countRes.rows[0].total).toBe(0);
    });
  });

  describe('Quick Table Operations: maintainTable & getMaintenanceCapabilities', () => {
    it('executes ANALYZE on SQLite table', async () => {
      const res = await tableManager.maintainTable({
        sessionId,
        database: '',
        table: 'users',
        operation: 'ANALYZE',
      });

      expect(res.success).toBe(true);
      expect(res.resultRows[0].status).toBe('OK');
      expect(res.resultRows[0].op).toBe('analyze');
    });

    it('executes CHECK on SQLite table', async () => {
      const res = await tableManager.maintainTable({
        sessionId,
        database: '',
        table: 'users',
        operation: 'CHECK',
      });

      expect(res.success).toBe(true);
      expect(res.resultRows[0].status).toBe('OK');
      expect(res.resultRows[0].Msg_text).toBe('ok');
    });

    it('executes OPTIMIZE on SQLite table', async () => {
      const res = await tableManager.maintainTable({
        sessionId,
        database: '',
        table: 'users',
        operation: 'OPTIMIZE',
      });

      expect(res.success).toBe(true);
      expect(res.resultRows[0].status).toBe('OK');
    });

    it('executes VACUUM on SQLite database', async () => {
      const res = await tableManager.maintainTable({
        sessionId,
        database: '',
        table: 'users',
        operation: 'VACUUM',
      });

      expect(res.success).toBe(true);
      expect(res.resultRows[0].status).toBe('OK');
    });

    it('returns UNSUPPORTED for operations not supported by dialect', async () => {
      const res = await tableManager.maintainTable({
        sessionId,
        database: '',
        table: 'users',
        operation: 'REPAIR',
      });

      expect(res.success).toBe(true);
      expect(res.resultRows[0].status).toBe('UNSUPPORTED');
      expect(res.resultRows[0].Msg_type).toBe('warning');
    });

    it('returns dialect capability matrix accurately', () => {
      const sqliteCaps = tableManager.getMaintenanceCapabilities('sqlite');
      expect(sqliteCaps.supportedOperations).toContain('ANALYZE');
      expect(sqliteCaps.supportedOperations).toContain('CHECK');
      expect(sqliteCaps.supportedOperations).toContain('OPTIMIZE');
      expect(sqliteCaps.supportedOperations).toContain('VACUUM');
      expect(sqliteCaps.supportedOperations).not.toContain('REPAIR');

      const pgCaps = tableManager.getMaintenanceCapabilities('postgres');
      expect(pgCaps.supportedOperations).toContain('ANALYZE');
      expect(pgCaps.supportedOperations).toContain('VACUUM');
      expect(pgCaps.supportedOperations).not.toContain('CHECK');
      expect(pgCaps.supportedOperations).not.toContain('REPAIR');

      const mysqlCaps = tableManager.getMaintenanceCapabilities('mysql');
      expect(mysqlCaps.supportedOperations).toContain('ANALYZE');
      expect(mysqlCaps.supportedOperations).toContain('CHECK');
      expect(mysqlCaps.supportedOperations).toContain('OPTIMIZE');
      expect(mysqlCaps.supportedOperations).toContain('REPAIR');
    });
  });

  describe('Category 8: PostgreSQL Multi-Schema Support', () => {
    function createMockPostgresSession(
      pgSessionId: string,
      queryHandler: (sql: string, params?: any[]) => Promise<{ rows: any[]; affectedRows?: number }>
    ) {
      const adapter: any = Object.assign(new EventEmitter(), {
        dialect: 'postgres',
        connect: vi.fn(async () => {}),
        disconnect: vi.fn(async () => {}),
        ping: vi.fn(async () => true),
        testConnection: vi.fn(async () => ({ success: true, latencyMs: 1 })),
        getServerInfo: vi.fn(async () => ({ version: '16.0', dialect: 'postgres' })),
        listDatabases: vi.fn(async () => ['app_db']),
        getStatus: vi.fn(() => 'CONNECTED'),
        startKeepalive: vi.fn(),
        stopKeepalive: vi.fn(),
        query: vi.fn(queryHandler),
      });

      (connectionManager as any).sessions.set(pgSessionId, {
        id: pgSessionId,
        sessionId: pgSessionId,
        profileId: 'pg-multi-schema',
        profile: {
          id: 'pg-multi-schema',
          name: 'PG Multi-Schema',
          dialect: 'postgres',
          host: 'localhost',
          port: 5432,
          database: 'app_db',
        },
        adapter,
        status: 'CONNECTED',
        databases: ['app_db'],
      });
      return adapter;
    }

    it('listObjects returns public tables unqualified and non-public schemas qualified', async () => {
      createMockPostgresSession('pg-list-sess', async (sql, params) => {
        if (sql.includes('information_schema.tables')) {
          if (params && params.length === 1) {
            return {
              rows: [{ schema: params[0], name: 'employees', tableType: 'BASE TABLE' }],
            };
          }
          return {
            rows: [
              { schema: 'public', name: 'settings', tableType: 'BASE TABLE' },
              { schema: 'auth', name: 'users', tableType: 'BASE TABLE' },
              { schema: 'hr', name: 'employees', tableType: 'BASE TABLE' },
              { schema: 'hr', name: 'v_active_staff', tableType: 'VIEW' },
            ],
          };
        }
        if (sql.includes('information_schema.routines')) {
          return { rows: [{ schema: 'hr', name: 'sync_emp' }] };
        }
        if (sql.includes('information_schema.triggers')) {
          return { rows: [{ schema: 'hr', name: 'trg_emp_audit' }] };
        }
        return { rows: [] };
      });

      const allObjects = await tableManager.listObjects('pg-list-sess', 'app_db');
      expect(allObjects.map((o) => ({ name: o.name, kind: o.kind, schema: o.schema }))).toEqual([
        { name: 'settings', kind: 'table', schema: 'public' },
        { name: 'auth.users', kind: 'table', schema: 'auth' },
        { name: 'hr.employees', kind: 'table', schema: 'hr' },
        { name: 'hr.v_active_staff', kind: 'view', schema: 'hr' },
        { name: 'hr.sync_emp', kind: 'routine', schema: 'hr' },
        { name: 'hr.trg_emp_audit', kind: 'trigger', schema: 'hr' },
      ]);

      const hrOnly = await tableManager.listObjects('pg-list-sess', 'app_db', 'hr');
      expect(hrOnly.some((o) => o.name === 'hr.employees' && o.schema === 'hr')).toBe(true);
    });

    it('getTableColumns, getTableSchema, queryTableData, and updateTableRow support schema.table identifiers', async () => {
      const executedQueries: { sql: string; params?: any[] }[] = [];
      createMockPostgresSession('pg-schema-sess', async (sql, params) => {
        executedQueries.push({ sql, params });
        if (sql.includes('FROM information_schema.columns')) {
          return {
            rows: [
              {
                column_name: 'id',
                data_type: 'integer',
                udt_name: 'int4',
                is_nullable: 'NO',
                column_default: "nextval('hr.employees_id_seq'::regclass)",
                character_maximum_length: null,
              },
              {
                column_name: 'user_id',
                data_type: 'integer',
                udt_name: 'int4',
                is_nullable: 'NO',
                column_default: null,
                character_maximum_length: null,
              },
              {
                column_name: 'full_name',
                data_type: 'character varying',
                udt_name: 'varchar',
                is_nullable: 'YES',
                column_default: null,
                character_maximum_length: 120,
              },
            ],
          };
        }
        if (sql.includes("tc.constraint_type = 'PRIMARY KEY'")) {
          return { rows: [{ column_name: 'id' }] };
        }
        if (sql.includes('FROM pg_index i')) {
          return { rows: [{ name: 'idx_hr_emp_user', is_unique: false, method: 'btree', column_name: 'user_id', options: 0 }] };
        }
        if (sql.includes("c.contype = 'f'")) {
          return {
            rows: [
              {
                constraint_name: 'fk_emp_user',
                column_name: 'user_id',
                foreign_table_schema: 'auth',
                foreign_table_name: 'users',
                foreign_column_name: 'id',
              },
            ],
          };
        }
        if (sql.includes('SELECT COUNT(*) AS total')) {
          return { rows: [{ total: 1 }] };
        }
        if (sql.includes('SELECT * FROM "hr"."employees"')) {
          return { rows: [{ id: 1, user_id: 10, full_name: 'Alice' }] };
        }
        if (sql.startsWith('UPDATE "hr"."employees"')) {
          return { rows: [], affectedRows: 1 };
        }
        return { rows: [] };
      });

      const colsRes = await tableManager.getTableColumns('pg-schema-sess', 'app_db', '"hr"."employees"');
      expect(colsRes.primaryKeys).toEqual(['id']);
      expect(colsRes.columns.map((c) => c.name)).toEqual(['id', 'user_id', 'full_name']);
      expect(executedQueries[0].params).toEqual(['hr', 'employees']);

      const schemaRes = await tableManager.getTableSchema('pg-schema-sess', 'app_db', 'hr.employees');
      expect(schemaRes.foreignKeys?.[0].referencedTable).toBe('auth.users');
      expect(schemaRes.indexes?.[0].name).toBe('idx_hr_emp_user');

      const queryRes = await tableManager.queryTableData({
        sessionId: 'pg-schema-sess',
        database: 'app_db',
        table: 'hr.employees',
      });
      expect(queryRes.rows).toEqual([{ id: 1, user_id: 10, full_name: 'Alice' }]);
      expect(executedQueries.some((q) => q.sql.includes('SELECT * FROM "hr"."employees"'))).toBe(true);

      const updateRes = await tableManager.updateTableRow({
        sessionId: 'pg-schema-sess',
        database: 'app_db',
        table: 'hr.employees',
        primaryKeyValues: { id: 1 },
        changes: { full_name: 'Bob' },
      });
      expect(updateRes.success).toBe(true);
      expect(executedQueries.some((q) => q.sql.startsWith('UPDATE "hr"."employees" SET'))).toBe(true);
    });

    it('generatePostgresCreate and generatePostgresAlter quote schema.table and keep bare constraint/rename names', () => {
      const schema = {
        database: 'app_db',
        tableName: 'hr.employees',
        columns: [
          { name: 'id', type: 'INTEGER', notNull: true, primaryKey: true, autoIncrement: true },
          { name: 'user_id', type: 'INTEGER', notNull: true, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [
          {
            name: 'fk_emp_user',
            columns: ['user_id'],
            referencedTable: 'auth.users',
            referencedColumns: ['id'],
          },
        ],
      };

      const createDdl = generatePostgresCreate(schema);
      expect(createDdl.sql).toContain('CREATE TABLE "hr"."employees"');
      expect(createDdl.sql).toContain('CONSTRAINT "employees_pkey" PRIMARY KEY ("id")');
      expect(createDdl.sql).toContain('REFERENCES "auth"."users" ("id")');

      const alterDdl = generatePostgresAlter(schema, {
        ...schema,
        tableName: 'hr.staff',
      });
      expect(alterDdl.sql).toContain('ALTER TABLE "hr"."employees" RENAME TO "staff";');
    });
  });

  describe('Production Large-DB Phase 1: Estimated Count, hasMore & Show All Cap', () => {
    it('MySQL uses estimated count when unfiltered and switches to exact COUNT(*) when exactCount=true or filtered', async () => {
      const executedQueries: { sql: string; params?: any[] }[] = [];
      const mockAdapter: any = {
        dialect: 'mysql',
        query: vi.fn(async (sql: string, params?: any[]) => {
          executedQueries.push({ sql, params });
          if (sql.startsWith('SHOW COLUMNS')) {
            return {
              rows: [{ Field: 'id', Type: 'int', Null: 'NO', Key: 'PRI', Default: null, Extra: '' }],
            };
          }
          if (sql.includes('information_schema.TABLES')) {
            return { rows: [{ total: 1250000 }] };
          }
          if (sql.includes('SELECT COUNT(*) AS total')) {
            return { rows: [{ total: 1250432 }] };
          }
          if (sql.includes('SELECT * FROM')) {
            // Return limit + 1 = 3 rows when limit=2
            return { rows: [{ id: 1 }, { id: 2 }, { id: 3 }] };
          }
          return { rows: [] };
        }),
      };

      await connectionManager.saveProfile({
        id: 'mysql-est-prof',
        name: 'MySQL Est Test',
        dialect: 'mysql',
        host: '127.0.0.1',
        database: 'prod_db',
      });
      vi.spyOn(connectionManager, 'getSession').mockReturnValue({
        id: 'mysql-est-sess',
        profileId: 'mysql-est-prof',
        profile: {
          id: 'mysql-est-prof',
          name: 'MySQL Est Test',
          dialect: 'mysql',
          host: '127.0.0.1',
          database: 'prod_db',
        },
        adapter: mockAdapter,
        serverInfo: { dialect: 'mysql', version: '8.0.36' },
        databases: ['prod_db'],
      });

      // 1. Default unfiltered -> estimated count + LIMIT (2 + 1) -> hasMore: true, rows.length: 2
      const estRes = await tableManager.queryTableData({
        sessionId: 'mysql-est-sess',
        database: 'prod_db',
        table: 'big_events',
        limit: 2,
      });
      expect(estRes.isEstimatedCount).toBe(true);
      expect(estRes.totalRowCount).toBe(1250000);
      expect(estRes.hasMore).toBe(true);
      expect(estRes.rows).toEqual([{ id: 1 }, { id: 2 }]);
      expect(executedQueries.some((q) => q.sql.includes('LIMIT 3 OFFSET 0'))).toBe(true);
      expect(executedQueries.some((q) => q.sql.includes('SELECT COUNT(*)'))).toBe(false);

      // 2. exactCount: true -> exact COUNT(*)
      executedQueries.length = 0;
      const exactRes = await tableManager.queryTableData({
        sessionId: 'mysql-est-sess',
        database: 'prod_db',
        table: 'big_events',
        limit: 2,
        exactCount: true,
      });
      expect(exactRes.isEstimatedCount).toBe(false);
      expect(exactRes.totalRowCount).toBe(1250432);
      expect(executedQueries.some((q) => q.sql.includes('SELECT COUNT(*)'))).toBe(true);

      // 3. Filtered -> exact COUNT(*)
      executedQueries.length = 0;
      const filteredRes = await tableManager.queryTableData({
        sessionId: 'mysql-est-sess',
        database: 'prod_db',
        table: 'big_events',
        limit: 2,
        filters: [{ column: 'id', operator: '>', value: 100 }],
      });
      expect(filteredRes.isEstimatedCount).toBe(false);
      expect(executedQueries.some((q) => q.sql.includes('SELECT COUNT(*)'))).toBe(true);
    });

    it('Postgres uses pg_class reltuples estimate when unfiltered and switches to exact COUNT(*) when exactCount=true', async () => {
      const executedQueries: { sql: string; params?: any[] }[] = [];
      const mockAdapter: any = {
        dialect: 'postgres',
        query: vi.fn(async (sql: string, params?: any[]) => {
          executedQueries.push({ sql, params });
          if (sql.includes('information_schema.columns')) {
            return { rows: [{ column_name: 'id', data_type: 'integer', udt_name: 'int4', is_nullable: 'NO' }] };
          }
          if (sql.includes("tc.constraint_type = 'PRIMARY KEY'")) {
            return { rows: [{ column_name: 'id' }] };
          }
          if (sql.includes('FROM pg_class c')) {
            return { rows: [{ total: '850000' }] };
          }
          if (sql.includes('SELECT COUNT(*) AS total')) {
            return { rows: [{ total: 850012 }] };
          }
          if (sql.includes('SELECT * FROM "analytics"."events"')) {
            return { rows: [{ id: 1 }] };
          }
          return { rows: [] };
        }),
      };

      vi.spyOn(connectionManager, 'getSession').mockReturnValue({
        id: 'pg-est-sess',
        profileId: 'pg-est-prof',
        profile: {
          id: 'pg-est-prof',
          name: 'PG Est Test',
          dialect: 'postgres',
          host: '127.0.0.1',
          database: 'app_db',
        },
        adapter: mockAdapter,
        serverInfo: { dialect: 'postgres', version: '16.0' },
        databases: ['app_db'],
      });

      const estRes = await tableManager.queryTableData({
        sessionId: 'pg-est-sess',
        database: 'app_db',
        table: 'analytics.events',
        limit: 10,
      });
      expect(estRes.isEstimatedCount).toBe(true);
      expect(estRes.totalRowCount).toBe(850000);
      expect(estRes.hasMore).toBe(false);
      expect(executedQueries.find((q) => q.sql.includes('FROM pg_class c'))?.params).toEqual(['analytics', 'events']);

      const exactRes = await tableManager.queryTableData({
        sessionId: 'pg-est-sess',
        database: 'app_db',
        table: 'analytics.events',
        limit: 10,
        exactCount: true,
      });
      expect(exactRes.isEstimatedCount).toBe(false);
      expect(exactRes.totalRowCount).toBe(850012);
    });

    it('reads Show All (limit=0) in pages of 800,000 rows, what the grid can scroll to', async () => {
      const mockRows = Array.from({ length: 800001 }, (_, idx) => ({ id: idx + 1 }));
      const mockAdapter: any = {
        dialect: 'sqlite',
        query: vi.fn(async (sql: string) => {
          if (sql.startsWith('PRAGMA table_info')) {
            return { rows: [{ name: 'id', type: 'INTEGER', pk: 1, notnull: 1 }] };
          }
          if (sql.includes('SELECT COUNT(*) AS total')) {
            return { rows: [{ total: 900000 }] };
          }
          if (sql.includes('LIMIT 800001')) {
            return { rows: mockRows };
          }
          return { rows: [] };
        }),
      };

      vi.spyOn(connectionManager, 'getSession').mockReturnValue({
        id: 'sqlite-cap-sess',
        profileId: 'sqlite-cap-prof',
        profile: {
          id: 'sqlite-cap-prof',
          name: 'SQLite Cap',
          dialect: 'sqlite',
          filePath: ':memory:',
        },
        adapter: mockAdapter,
        serverInfo: { dialect: 'sqlite', version: '3.45.0' },
        databases: ['main'],
      });

      const res = await tableManager.queryTableData({
        sessionId: 'sqlite-cap-sess',
        database: 'main',
        table: 'huge_table',
        limit: 0,
      });

      expect(res.isEstimatedCount).toBe(false);
      expect(res.hasMore).toBe(true);
      expect(res.rows.length).toBe(800000);
      expect(res.totalRowCount).toBe(900000);

      // the rest is on page 2
      await tableManager.queryTableData({
        sessionId: 'sqlite-cap-sess',
        database: 'main',
        table: 'huge_table',
        limit: 0,
        page: 2,
      });
      expect(mockAdapter.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT 800001 OFFSET 800000'), expect.anything());
    });

    it('falls back to exact COUNT(*) when MySQL/Postgres estimated query fails or returns -1/null, and clamps 0 estimate when rows exist', async () => {
      // 1. MySQL: empty database uses DATABASE(), null estimate falls back to exact COUNT(*)
      const mysqlQueries: { sql: string; params?: any[] }[] = [];
      const mysqlAdapter: any = {
        dialect: 'mysql',
        query: vi.fn(async (sql: string, params?: any[]) => {
          mysqlQueries.push({ sql, params });
          if (sql.startsWith('SHOW COLUMNS')) {
            return { rows: [{ Field: 'id', Type: 'int', Null: 'NO', Key: 'PRI', Default: null, Extra: '' }] };
          }
          if (sql.includes('information_schema.TABLES')) {
            return { rows: [{ total: null }] };
          }
          if (sql.includes('SELECT COUNT(*) AS total')) {
            return { rows: [{ total: 42 }] };
          }
          if (sql.includes('SELECT * FROM')) {
            return { rows: [{ id: 1 }, { id: 2 }] };
          }
          return { rows: [] };
        }),
      };

      vi.spyOn(connectionManager, 'getSession').mockReturnValue({
        id: 'mysql-fallback-sess',
        profileId: 'mysql-fallback-prof',
        profile: { id: 'mysql-fallback-prof', name: 'MySQL Fallback', dialect: 'mysql', host: '127.0.0.1' },
        adapter: mysqlAdapter,
        serverInfo: { dialect: 'mysql', version: '8.0.36' },
        databases: [],
      });

      const mysqlRes = await tableManager.queryTableData({
        sessionId: 'mysql-fallback-sess',
        database: '',
        table: 'events',
        limit: 10,
      });
      expect(mysqlQueries.some((q) => q.sql.includes('TABLE_SCHEMA = DATABASE()') && q.params?.length === 1)).toBe(true);
      expect(mysqlRes.isEstimatedCount).toBe(false);
      expect(mysqlRes.totalRowCount).toBe(42);
      expect(mysqlRes.hasMore).toBe(false);

      // 2. Postgres: reltuples = -1 falls back to exact COUNT(*), and reltuples = 0 with rows clamps totalRowCount
      let pgRelTuples: number = -1;
      const pgQueries: { sql: string; params?: any[] }[] = [];
      const pgAdapter: any = {
        dialect: 'postgres',
        query: vi.fn(async (sql: string, params?: any[]) => {
          pgQueries.push({ sql, params });
          if (sql.includes('information_schema.columns')) {
            return { rows: [{ column_name: 'id', data_type: 'integer', udt_name: 'int4', is_nullable: 'NO' }] };
          }
          if (sql.includes("tc.constraint_type = 'PRIMARY KEY'")) {
            return { rows: [{ column_name: 'id' }] };
          }
          if (sql.includes('FROM pg_class c')) {
            return { rows: [{ total: String(pgRelTuples) }] };
          }
          if (sql.includes('SELECT COUNT(*) AS total')) {
            return { rows: [{ total: 15 }] };
          }
          if (sql.includes('SELECT * FROM')) {
            return { rows: [{ id: 11 }, { id: 12 }] };
          }
          return { rows: [] };
        }),
      };

      vi.spyOn(connectionManager, 'getSession').mockReturnValue({
        id: 'pg-fallback-sess',
        profileId: 'pg-fallback-prof',
        profile: { id: 'pg-fallback-prof', name: 'PG Fallback', dialect: 'postgres', host: '127.0.0.1', database: 'app_db' },
        adapter: pgAdapter,
        serverInfo: { dialect: 'postgres', version: '16.0' },
        databases: ['app_db'],
      });

      const pgNegRes = await tableManager.queryTableData({
        sessionId: 'pg-fallback-sess',
        database: 'app_db',
        table: 'fresh_table',
        limit: 10,
      });
      expect(pgNegRes.isEstimatedCount).toBe(false);
      expect(pgNegRes.totalRowCount).toBe(15);

      pgRelTuples = 0;
      const pgZeroRes = await tableManager.queryTableData({
        sessionId: 'pg-fallback-sess',
        database: 'app_db',
        table: 'fresh_table',
        page: 2,
        limit: 10,
      });
      expect(pgZeroRes.isEstimatedCount).toBe(true);
      expect(pgZeroRes.totalRowCount).toBe(12); // offset (10) + rows.length (2)
    });
  });
});
