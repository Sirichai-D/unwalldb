// @vitest-environment node
/**
 * A5: the table structure is read completely, so the Designer, Dump, Transfer and Sync keep every
 * property. Needs throwaway servers in UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL; creates and
 * drops only databases and schemas prefixed `unwalldb_r3_a5`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import { SqlDumpService } from '../../src/main/services/dump/sql-dump-service';
import { SqlBatchExecutor } from '../../src/main/services/dump/sql-batch-executor';
import { DataTransferService, mapColumnTypeCrossDialect } from '../../src/main/services/transfer/data-transfer-service';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';
import { generateMySQLCreate, formatMySQLColumn } from '../../src/shared/ddl/mysql-table-ddl';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';
import type { TableColumnDefinition, TableSchema } from '../../src/shared/types/designer';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const SHARED = 'unwalldb_stress_tmp';
const SRC = 'unwalldb_r3_a5';
const COPY = 'unwalldb_r3_a5_copy';

describe('MySQL string literals in DDL', () => {
  const column = (extra: Partial<TableColumnDefinition>): TableColumnDefinition => ({
    name: 'c', type: 'VARCHAR', length: 20, notNull: false, primaryKey: false, ...extra,
  });

  it('escapes a backslash in a default and a comment', () => {
    const sql = formatMySQLColumn(column({ defaultValue: String.raw`a\b'c`, comment: String.raw`x\y` }));
    expect(sql).toContain(String.raw`DEFAULT 'a\\b''c'`);
    expect(sql).toContain(String.raw`COMMENT 'x\\y'`);
  });

  it('escapes a backslash in the table comment', () => {
    const schema = { database: 'd', tableName: 't', columns: [column({})], indexes: [], foreignKeys: [], comment: 'a\\' };
    expect(generateMySQLCreate(schema).sql).toContain(String.raw`COMMENT='a\\'`);
  });

  it.each(['notnull', 'is null', 'call now()', 'current_timestamp note'])('quotes the text default %s', (value) => {
    expect(formatMySQLColumn(column({ defaultValue: value }))).toContain(`DEFAULT '${value}'`);
  });

  it.each(['NULL', 'CURRENT_TIMESTAMP', 'current_timestamp(6)', 'NOW()'])('leaves %s as SQL', (value) => {
    expect(formatMySQLColumn(column({ defaultValue: value }))).toContain(`DEFAULT ${value}`);
  });
});

describe('cross-dialect array type', () => {
  it('is emitted as before the element type was read', () => {
    const col = { name: 'a', type: 'character varying(5)[]', notNull: false, primaryKey: false };
    expect(mapColumnTypeCrossDialect(col, 'postgres', 'sqlite').type).toBe('ARRAY');
    expect(mapColumnTypeCrossDialect(col, 'postgres', 'postgres').type).toBe('character varying(5)[]');
  });
});

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-a5-'));
  const manager = new ConnectionManager();
  const logger = new HistoryLogger(path.join(dir, 'logs'));
  const tables = new TableManager(manager, logger);
  return {
    dir,
    manager,
    tables,
    dump: new SqlDumpService(manager, tables, logger),
    batch: new SqlBatchExecutor(manager, logger),
    transfer: new DataTransferService(manager, tables, logger),
    sync: new StructureDataSyncService(manager, tables, logger),
  };
}

async function open(h: ReturnType<typeof harness>, id: string, profile: Record<string, unknown>) {
  await h.manager.saveProfile({ id, name: id, ...profile } as any);
  return (await h.manager.connect(id)).sessionId;
}

const serverProfile = (dialect: string, url: string, database: string) => {
  const u = new URL(url);
  return {
    dialect,
    host: u.hostname,
    port: Number(u.port),
    username: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database,
  };
};

/** Fails the metadata statements matching `pattern`, as a lost privilege or connection would */
function breakQueries(h: ReturnType<typeof harness>, sessionId: string, pattern: RegExp) {
  const adapter = h.manager.getSession(sessionId)!.adapter as any;
  const method = adapter.queryInDatabase ? 'queryInDatabase' : 'query';
  const real = adapter[method].bind(adapter);
  vi.spyOn(adapter, method).mockImplementation((...args: any[]) => {
    const sql = String(method === 'query' ? args[0] : args[1]);
    return pattern.test(sql) ? Promise.reject(new Error('boom')) : real(...args);
  });
}

const mysqlUrl = process.env.UNWALLDB_TEST_MYSQL_URL;

describe.skipIf(!mysqlUrl)('MySQL table structure', () => {
  let h: ReturnType<typeof harness>;
  let id: string;
  const q = (sql: string) => h.manager.getSession(id)!.adapter.query<any>(sql);
  const ddl = async (db: string, table = 'c') =>
    String((await q(`SHOW CREATE TABLE ${db}.${table}`)).rows[0]['Create Table']);
  const data = async (db: string) => (await q(`SELECT * FROM ${db}.c ORDER BY id`)).rows;
  const dropAll = async () => {
    for (const db of [SRC, COPY]) await q(`DROP DATABASE IF EXISTS ${db}`);
  };

  const parent = 'CREATE TABLE p (a INT, b INT, PRIMARY KEY (a, b))';
  const child = String.raw`CREATE TABLE c (
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    a INT, b INT,
    u INT(6) UNSIGNED ZEROFILL,
    ts TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    d VARCHAR(20) DEFAULT 'a\\b' COMMENT 'x\\y',
    n VARCHAR(10) DEFAULT 'is null',
    e VARCHAR(30) DEFAULT (concat('p''q', 'r\\s')),
    g INT AS (u + 1) STORED,
    v VARCHAR(40) AS (concat(d, 'x''y\\z')) VIRTUAL NOT NULL COMMENT 'c\\d',
    other VARCHAR(10),
    k VARCHAR(20) DEFAULT 'NULL',
    m VARCHAR(20) DEFAULT '(none)',
    w VARCHAR(30) DEFAULT 'CURRENT_TIMESTAMP',
    UNIQUE KEY uq_other (other),
    CONSTRAINT c_fk FOREIGN KEY (a, b) REFERENCES p (a, b) ON DELETE CASCADE ON UPDATE SET NULL
  ) COMMENT 'tbl\\comment'`;
  const rows = String.raw`INSERT INTO c (a, b, u, d, other) VALUES (1, 2, 7, 'one\\two', 'x'), (NULL, NULL, 8, DEFAULT, 'y')`;

  beforeEach(async () => {
    h = harness();
    id = await open(h, 'a5-mysql', serverProfile('mysql', mysqlUrl!, SHARED));
    await dropAll();
    for (const db of [SRC, COPY]) await q(`CREATE DATABASE ${db}`);
    const made = await h.tables.applySchemaDiff(id, [parent, child, 'INSERT INTO p VALUES (1, 2)', rows], SRC);
    expect(made.error).toBeUndefined();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await dropAll().catch(() => {});
    await h.manager.disconnectAll();
    fs.rmSync(h.dir, { recursive: true, force: true });
  });

  /** The statement the Designer would run for `edit` */
  const design = async (edit: (schema: TableSchema) => void) => {
    const original = await h.tables.getTableSchema(id, SRC, 'c');
    const current = structuredClone(original);
    edit(current);
    return generateTableDDLDiff('mysql', original, current).statements;
  };

  it('keeps every property when another column is changed', async () => {
    const before = await ddl(SRC);
    const statements = await design((s) => (s.columns.find((c) => c.name === 'other')!.length = 25));
    expect(await h.tables.applySchemaDiff(id, statements, SRC)).toMatchObject({ success: true });
    expect(await ddl(SRC)).toBe(before.replace('`other` varchar(10)', '`other` varchar(25)'));
  });

  it.each(['k', 'm', 'w'])('keeps the text default of column %s when that column is changed', async (name) => {
    const before = await ddl(SRC);
    const statements = await design((schema) => {
      const column = schema.columns.find((c) => c.name === name)!;
      column.length = Number(column.length) + 1;
    });
    expect(await h.tables.applySchemaDiff(id, statements, SRC)).toMatchObject({ success: true });
    const length = name === 'w' ? 30 : 20;
    expect(await ddl(SRC)).toBe(before.replace(`\`${name}\` varchar(${length})`, `\`${name}\` varchar(${length + 1})`));
  });

  it('reads enough to create the same table again', async () => {
    for (const table of ['p', 'c']) {
      const schema = await h.tables.getTableSchema(id, SRC, table);
      const result = await h.tables.applySchemaDiff(id, generateTableDDLDiff('mysql', null, schema).statements, COPY);
      expect(result.error).toBeUndefined();
    }
    // the counter is data, not structure
    expect(await ddl(COPY)).toBe((await ddl(SRC)).replace(/ AUTO_INCREMENT=\d+/, ''));
  });

  it('reads the foreign key when no database is named', async () => {
    const own = await open(h, 'a5-mysql-own', serverProfile('mysql', mysqlUrl!, SRC));
    const schema = await h.tables.getTableSchema(own, '', 'c');
    expect(schema.foreignKeys).toMatchObject([{ name: 'c_fk', onDelete: 'CASCADE', onUpdate: 'SET NULL' }]);
    expect(schema.comment).toBe(String.raw`tbl\comment`);
  });

  it.each([
    ['indexes', /^SHOW INDEX/],
    ['foreign keys', /KEY_COLUMN_USAGE/],
    ['table options', /information_schema\.TABLES/],
  ])('fails, naming the table, when the %s cannot be read', async (what, pattern) => {
    breakQueries(h, id, pattern);
    await expect(h.tables.getTableSchema(id, SRC, 'c')).rejects.toThrow(new RegExp(`${what} of table "c": boom`));
  });

  it.each([true, false])('dumps and restores the same tables and rows (completeInsert %s)', async (completeInsert) => {
    const filePath = path.join(h.dir, 'dump.sql');
    const dumped = await h.dump.dumpSql({
      sessionId: id, database: SRC, mode: 'structure_and_data', filePath, completeInsert,
    });
    expect(dumped.success, dumped.error).toBe(true);
    const restored = await h.batch.executeSqlFile({ sessionId: id, database: COPY, filePath });
    expect(restored.success, JSON.stringify(restored)).toBe(true);
    for (const table of ['p', 'c']) expect(await ddl(COPY, table)).toBe(await ddl(SRC, table));
    expect(await data(COPY)).toEqual(await data(SRC));
  });

  const transfer = (extra: Record<string, unknown>) =>
    h.transfer.transferData({
      sourceSessionId: id, sourceDatabase: SRC, targetType: 'connection', targetSessionId: id,
      targetDatabase: COPY, tables: ['p', 'c'], createTables: true, copyRecords: true, ...extra,
    });

  it('transfers a table with generated columns', async () => {
    const moved = await transfer({});
    expect(moved.success, JSON.stringify(moved)).toBe(true);
    expect(await ddl(COPY)).toBe(await ddl(SRC));
    expect(await data(COPY)).toEqual(await data(SRC));
  });

  it('copies the values when the existing target column is not generated', async () => {
    await h.tables.applySchemaDiff(id, [
      'CREATE TABLE c (id INT PRIMARY KEY, a INT, b INT, u INT, ts TIMESTAMP(3), d VARCHAR(20), ' +
        'n VARCHAR(10), e VARCHAR(30), g INT, v VARCHAR(40), other VARCHAR(10), k VARCHAR(20), m VARCHAR(20), w VARCHAR(30))',
    ], COPY);
    const moved = await transfer({ tables: ['c'], createTables: false, dropTargetTable: false });
    expect(moved.success, JSON.stringify(moved)).toBe(true);
    expect((await data(COPY)).map((r) => r.g)).toEqual([8, 9]);
  });

  it('synchronises rows of a table with generated columns', async () => {
    const moved = await transfer({ copyRecords: false });
    expect(moved.success, JSON.stringify(moved)).toBe(true);
    await h.tables.applySchemaDiff(id, [
      'INSERT INTO p VALUES (1, 2)',
      `INSERT INTO c (id, a, b, ts, d, other) VALUES (1, 1, 2, '2020-01-01', 'old', 'x')`,
    ], COPY);
    const compared = await h.sync.compareData({
      sourceSessionId: id, sourceDatabase: SRC, targetSessionId: id, targetDatabase: COPY, tableName: 'c',
    });
    expect(compared.error).toBeUndefined();
    expect([compared.insertCount, compared.updateCount]).toEqual([1, 1]);
    const applied = await h.sync.executeDataSync({
      targetSessionId: id, targetDatabase: COPY, tableName: 'c', sqlStatements: compared.syncSqlStatements,
    });
    expect(applied.errors).toEqual([]);
    expect(await data(COPY)).toEqual(await data(SRC));
  });
});

const pgUrl = process.env.UNWALLDB_TEST_PG_URL;

describe.skipIf(!pgUrl)('PostgreSQL table structure', () => {
  let h: ReturnType<typeof harness>;
  let id: string;
  const q = async (sql: string, params?: any[]) => (await h.manager.getSession(id)!.adapter.query<any>(sql, params)).rows;
  const dropAll = () => q(`DROP SCHEMA IF EXISTS ${SRC} CASCADE`);
  /** Columns and foreign keys as the catalog describes them */
  const catalog = async (table: string) => ({
    columns: await q(
      `SELECT attname, format_type(atttypid, atttypmod) AS type, attnotnull,
         pg_get_expr(adbin, adrelid) AS def
       FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid = attrelid AND adnum = attnum
       WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
      [`${SRC}.${table}`]
    ),
    foreignKeys: await q(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = $1::regclass AND contype = 'f' ORDER BY conname`,
      [`${SRC}.${table}`]
    ),
  });

  beforeEach(async () => {
    h = harness();
    id = await open(h, 'a5-pg', serverProfile('postgres', pgUrl!, SHARED));
    await dropAll();
    for (const sql of [
      `CREATE SCHEMA ${SRC}`,
      `CREATE TYPE ${SRC}."Mood" AS ENUM ('ok', 'bad')`,
      `CREATE TABLE ${SRC}.p (a INT, b INT, PRIMARY KEY (a, b))`,
      // the same constraint name on another table must not leak into c
      `CREATE TABLE ${SRC}.decoy (x INT, y INT,
         CONSTRAINT c_fk FOREIGN KEY (x, y) REFERENCES ${SRC}.p (a, b))`,
      `CREATE TABLE ${SRC}.c (
         id INT PRIMARY KEY, pa INT, pb INT,
         nums INTEGER[], names VARCHAR(5)[], prices NUMERIC(10,2)[],
         mood ${SRC}."Mood" DEFAULT 'ok', moods ${SRC}."Mood"[],
         note VARCHAR(10),
         CONSTRAINT c_fk FOREIGN KEY (pb, pa) REFERENCES ${SRC}.p (b, a) ON DELETE SET NULL ON UPDATE CASCADE)`,
    ]) await q(sql);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await dropAll().catch(() => {});
    await h.manager.disconnectAll();
    fs.rmSync(h.dir, { recursive: true, force: true });
  });

  it('pairs the columns of a multi-column foreign key and names the real types', async () => {
    const schema = await h.tables.getTableSchema(id, SHARED, `${SRC}.c`);
    expect(schema.foreignKeys).toEqual([
      {
        name: 'c_fk', columns: ['pb', 'pa'], referencedTable: `${SRC}.p`, referencedColumns: ['b', 'a'],
        onDelete: 'SET NULL', onUpdate: 'CASCADE',
      },
    ]);
    expect(schema.columns.slice(3, 8).map((c) => c.type)).toEqual([
      'integer[]', 'character varying(5)[]', 'numeric(10,2)[]', `${SRC}."Mood"`, `${SRC}."Mood"[]`,
    ]);
  });

  it('keeps every property when another column is changed', async () => {
    const before = await catalog('c');
    const original = await h.tables.getTableSchema(id, SHARED, `${SRC}.c`);
    const current = structuredClone(original);
    current.columns.find((c) => c.name === 'note')!.length = 25;
    const { statements } = generateTableDDLDiff('postgres', original, current);
    expect(await h.tables.applySchemaDiff(id, statements, SHARED)).toMatchObject({ success: true });
    before.columns.find((c) => c.attname === 'note')!.type = 'character varying(25)';
    expect(await catalog('c')).toEqual(before);
  });

  it('reads enough to create the same table again', async () => {
    const schema = await h.tables.getTableSchema(id, SHARED, `${SRC}.c`);
    const { statements } = generateTableDDLDiff('postgres', null, { ...schema, tableName: `${SRC}.c_copy` });
    const result = await h.tables.applySchemaDiff(id, statements, SHARED);
    expect(result.error).toBeUndefined();
    expect(await catalog('c_copy')).toEqual(await catalog('c'));
  });

  it('changes an array column to another element type', async () => {
    const original = await h.tables.getTableSchema(id, SHARED, `${SRC}.c`);
    const current = structuredClone(original);
    current.columns.find((c) => c.name === 'moods')!.type = `${SRC}."Mood"`;
    current.columns.find((c) => c.name === 'nums')!.type = 'bigint[]';
    const { statements } = generateTableDDLDiff('postgres', original, current);
    expect(statements.join('\n')).toContain(`TYPE ${SRC}."Mood";`);
  });

  it.each([
    ['indexes', /FROM pg_index i/],
    ['foreign keys', /FOREIGN KEY|contype/],
  ])('fails, naming the table, when the %s cannot be read', async (what, pattern) => {
    breakQueries(h, id, pattern);
    await expect(h.tables.getTableSchema(id, SHARED, `${SRC}.c`)).rejects.toThrow(
      new RegExp(`${what} of table "${SRC}.c": boom`)
    );
  });
});

describe('SQLite table structure', () => {
  let h: ReturnType<typeof harness>;
  let id: string;

  beforeEach(async () => {
    h = harness();
    id = await open(h, 'a5-sqlite', { dialect: 'sqlite', filePath: path.join(h.dir, 'a5.db') });
    const db = h.manager.getSession(id)!.adapter;
    await db.query('CREATE TABLE p (id INTEGER PRIMARY KEY)');
    await db.query('CREATE TABLE c (id INTEGER PRIMARY KEY, p INTEGER REFERENCES p(id), n TEXT UNIQUE)');
    await db.query('CREATE INDEX c_n ON c (n)');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await h.manager.disconnectAll();
    fs.rmSync(h.dir, { recursive: true, force: true });
  });

  it.each([
    ['indexes', /PRAGMA index_list/],
    ['foreign keys', /PRAGMA foreign_key_list/],
  ])('fails, naming the table, when the %s cannot be read', async (what, pattern) => {
    breakQueries(h, id, pattern);
    await expect(h.tables.getTableSchema(id, 'main', 'c')).rejects.toThrow(new RegExp(`${what} of table "c": boom`));
  });
});
