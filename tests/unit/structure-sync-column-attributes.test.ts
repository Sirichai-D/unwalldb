// @vitest-environment node
/**
 * Structure Sync reports every column attribute, and its ALTER restates the source definition.
 * The server cases need UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { TableManager } from '../../src/main/services/table/table-manager';
import { StructureDataSyncService } from '../../src/main/services/sync/structure-data-sync-service';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';
import type { TableColumnDefinition, TableSchema } from '../../src/shared/types/designer';

const col = (name: string, type: string, extra: Partial<TableColumnDefinition> = {}): TableColumnDefinition => ({
  name,
  type,
  notNull: false,
  primaryKey: false,
  defaultValue: null,
  ...extra,
});

/** Runs the real compare over two in-memory schemas */
async function compare(dialect: 'mysql' | 'postgres', source: TableColumnDefinition, target: TableColumnDefinition) {
  const manager = {
    getSessionFor: (id: string) => ({
      profile: { dialect },
      adapter: { query: async () => ({ rows: dialect === 'mysql' ? [{ t: 't' }] : [{ schema: 'public', name: 't' }] }) },
      id,
    }),
  } as unknown as ConnectionManager;
  const tables = {
    getTableSchema: async (id: string): Promise<TableSchema> => ({
      database: 'd',
      tableName: 't',
      columns: [id === 's' ? source : target],
      indexes: [],
      foreignKeys: [],
    }),
  } as unknown as TableManager;
  const logger = new HistoryLogger({ logDirectory: path.join(os.tmpdir(), 'unwalldb-sync-cols') });
  const service = new StructureDataSyncService(manager, tables, logger);
  const res = await service.compareStructure({
    sourceSessionId: 's',
    targetSessionId: 'g',
    sourceDatabase: 'd',
    targetDatabase: 'd',
  });
  return res.items[0];
}

describe('column attributes in the structure comparison', () => {
  it.each([
    ['length', col('c', 'VARCHAR', { length: 200 }), col('c', 'VARCHAR', { length: 50 }), 'VARCHAR(200)'],
    ['scale', col('c', 'DECIMAL', { length: 10, decimals: 4 }), col('c', 'DECIMAL', { length: 10, decimals: 2 }), 'DECIMAL(10,4)'],
    ['precision', col('c', 'DECIMAL', { length: 12 }), col('c', 'DECIMAL', { length: 10 }), 'DECIMAL(12)'],
    ['nullability', col('c', 'INT', { notNull: true }), col('c', 'INT'), 'INT NOT NULL'],
    ['default', col('c', 'INT', { defaultValue: '5' }), col('c', 'INT'), "DEFAULT '5'"],
    ['empty default', col('c', 'TEXT', { defaultValue: "''" }), col('c', 'TEXT'), "DEFAULT ''"],
    ['comment', col('c', 'INT', { comment: 'new' }), col('c', 'INT', { comment: 'old' }), "COMMENT 'new'"],
    ['unsigned', col('c', 'INT', { unsigned: true }), col('c', 'INT'), 'INT UNSIGNED'],
    ['on update', col('c', 'TIMESTAMP', { onUpdate: 'CURRENT_TIMESTAMP' }), col('c', 'TIMESTAMP'), 'ON UPDATE CURRENT_TIMESTAMP'],
    ['collation', col('c', 'VARCHAR', { length: 5, collation: 'utf8mb4_bin' }), col('c', 'VARCHAR', { length: 5 }), 'COLLATE utf8mb4_bin'],
  ])('reports a different %s and writes the ALTER', async (_name, source, target, expected) => {
    const item = await compare('mysql', source, target);
    expect(item.status).toBe('modified');
    expect(item.ddlStatements).toHaveLength(1);
    expect(item.ddlStatements[0]).toContain('MODIFY COLUMN');
    expect(item.ddlStatements[0]).toContain(expected);
  });

  it('treats equal columns, and integer display widths, as identical', async () => {
    const same = col('c', 'DECIMAL', { length: 10, decimals: 2, comment: 'x' });
    expect((await compare('mysql', same, { ...same })).status).toBe('identical');
    expect((await compare('mysql', col('c', 'INT', { length: 11 }), col('c', 'INT'))).status).toBe('identical');
  });

  it.each([
    ['scale', col('c', 'NUMERIC', { length: 10, decimals: 4 }), col('c', 'NUMERIC', { length: 10, decimals: 2 }), 'TYPE NUMERIC(10, 4)'],
    ['removed comment', col('c', 'INTEGER'), col('c', 'INTEGER', { comment: 'old' }), `."c" IS ''`],
  ])('writes the PostgreSQL ALTER for a %s', async (_name, source, target, expected) => {
    const item = await compare('postgres', source, target);
    expect(item.ddlStatements.join('\n')).toContain(expected);
  });
});

const SERVERS = [
  {
    dialect: 'mysql' as const,
    url: process.env.UNWALLDB_TEST_MYSQL_URL,
    source: `(id int unsigned NOT NULL, name varchar(200) NOT NULL DEFAULT '' COMMENT 'full name', price decimal(10,4),
      code varchar(10) COLLATE utf8mb4_bin, at timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`,
    target: `(id int NOT NULL, name varchar(50), price decimal(10,2), code varchar(10), at timestamp NULL)`,
  },
  {
    dialect: 'postgres' as const,
    url: process.env.UNWALLDB_TEST_PG_URL,
    source: `(id integer NOT NULL, name varchar(200) NOT NULL DEFAULT '', price numeric(10,4));
      COMMENT ON COLUMN w2_src.name IS 'full name'`,
    target: `(id integer NOT NULL, name varchar(50), price numeric(10,2))`,
  },
];

for (const { dialect, url, source, target } of SERVERS) {
  describe.skipIf(!url)(`structure sync on a real ${dialect}`, () => {
    it('applies its ALTERs and then reads the same columns from both tables', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-sync-cols-'));
      const manager = new ConnectionManager();
      const u = new URL(url!);
      try {
        await manager.saveProfile({
          id: `w2-sync-${dialect}`,
          name: `w2-sync-${dialect}`,
          dialect,
          host: u.hostname,
          port: Number(u.port),
          username: decodeURIComponent(u.username),
          password: decodeURIComponent(u.password),
          database: 'unwalldb_stress_tmp',
        } as any);
        const sessionId = (await manager.connect(`w2-sync-${dialect}`)).sessionId!;
        const adapter = manager.getSession(sessionId)!.adapter;
        const logger = new HistoryLogger({ logDirectory: tempDir });
        const tables = new TableManager(manager, logger);
        const setup = [`DROP TABLE IF EXISTS w2_src`, `DROP TABLE IF EXISTS w2_dst`, `CREATE TABLE w2_src ${source}`, `CREATE TABLE w2_dst ${target}`];
        for (const sql of setup.join(';').split(';')) await adapter.query(sql);

        const columns = async (name: string) => (await tables.getTableSchema(sessionId, 'unwalldb_stress_tmp', name)).columns;
        const wanted = await columns('w2_src');
        const from = await tables.getTableSchema(sessionId, 'unwalldb_stress_tmp', 'w2_src');
        const to = await tables.getTableSchema(sessionId, 'unwalldb_stress_tmp', 'w2_dst');
        const diff = generateTableDDLDiff(dialect, to, { ...from, tableName: 'w2_dst' });
        for (const sql of diff.statements) await adapter.query(sql);

        expect(await columns('w2_dst')).toEqual(wanted);
        await adapter.query('DROP TABLE w2_src');
        await adapter.query('DROP TABLE w2_dst');
      } finally {
        await manager.disconnectAll();
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
}

describe.skipIf(!process.env.UNWALLDB_TEST_MYSQL_URL)('MySQL expression defaults and generated columns', () => {
  it('keeps the expression, and leaves generated columns alone with a note', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-sync-gen-'));
    const manager = new ConnectionManager();
    const u = new URL(process.env.UNWALLDB_TEST_MYSQL_URL!);
    try {
      await manager.saveProfile({
        id: 'w2-gen',
        name: 'w2-gen',
        dialect: 'mysql',
        host: u.hostname,
        port: Number(u.port),
        username: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: 'unwalldb_stress_tmp',
      } as any);
      const sessionId = (await manager.connect('w2-gen')).sessionId!;
      const adapter = manager.getSession(sessionId)!.adapter;
      const logger = new HistoryLogger({ logDirectory: tempDir });
      const tables = new TableManager(manager, logger);
      const define = (n: number) =>
        `(token varchar(${n}) DEFAULT (concat('a','-',uuid())), base int,
          s varchar(${n}) GENERATED ALWAYS AS (concat('s', base)) STORED,
          v varchar(${n}) GENERATED ALWAYS AS (concat('v', base)) VIRTUAL)`;
      await adapter.query('DROP TABLE IF EXISTS w2_gsrc');
      await adapter.query('DROP TABLE IF EXISTS w2_gdst');
      await adapter.query(`CREATE TABLE w2_gsrc ${define(200)}`);
      await adapter.query(`CREATE TABLE w2_gdst ${define(50)}`);

      const source = await tables.getTableSchema(sessionId, 'unwalldb_stress_tmp', 'w2_gsrc');
      const target = await tables.getTableSchema(sessionId, 'unwalldb_stress_tmp', 'w2_gdst');
      const diff = generateTableDDLDiff('mysql', target, { ...source, tableName: 'w2_gdst' });
      expect(diff.warnings).toHaveLength(2);

      const service = new StructureDataSyncService(manager, tables, logger);
      const res = await service.executeStructureSync({
        targetSessionId: sessionId,
        targetDatabase: 'unwalldb_stress_tmp',
        ddlStatements: diff.statements,
      });
      expect(res.errors).toEqual([]);

      await adapter.query('INSERT INTO w2_gdst (base) VALUES (1)');
      const row = (await adapter.query<any>('SELECT * FROM w2_gdst')).rows[0];
      expect(row.token).toMatch(/^a-[0-9a-f-]{36}$/);
      expect([row.s, row.v]).toEqual(['s1', 'v1']);
      await adapter.query('DROP TABLE w2_gsrc');
      await adapter.query('DROP TABLE w2_gdst');
    } finally {
      await manager.disconnectAll();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
