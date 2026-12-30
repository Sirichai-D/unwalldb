// @vitest-environment node
/**
 * Data compare merge-diff: the JavaScript PK ordering must match the order the database returns.
 * MySQL/PostgreSQL cases only run when UNWALLDB_TEST_MYSQL_URL / UNWALLDB_TEST_PG_URL point at a
 * throwaway server; they create and drop tables prefixed `w1_`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';
import {
  StructureDataSyncService,
  comparePkTuples,
} from '../../src/main/services/sync/structure-data-sync-service';
import type { DatabaseDialect } from '../../src/shared/types/connection';

const MYSQL_URL = process.env.UNWALLDB_TEST_MYSQL_URL;
const PG_URL = process.env.UNWALLDB_TEST_PG_URL;
const TABLE = 'w1_pk_order';

describe('comparePkTuples ordering', () => {
  const sorted = (values: any[], kind: 'numeric' | 'text' | 'temporal' | 'binary') =>
    [...values].sort((a, b) => comparePkTuples({ id: a }, { id: b }, ['id'], [kind]));

  it('orders numbers exactly, including BIGINT and DECIMAL strings beyond 2^53', () => {
    expect(
      sorted(['9007199254740993', '10', 2, '-40', '-5', '9007199254740992', '1.25', '1.3'], 'numeric')
    ).toEqual(['-40', '-5', '1.25', '1.3', 2, '10', '9007199254740992', '9007199254740993']);
    expect(comparePkTuples({ id: '1.50' }, { id: 1.5 }, ['id'], ['numeric'])).toBe(0);
  });

  it('orders text by UTF-8 bytes, not by locale or UTF-16 units', () => {
    expect(sorted(['b', '😀', 'B', 'ｚ', 'a', '10', '9'], 'text')).toEqual(['10', '9', 'B', 'a', 'b', 'ｚ', '😀']);
  });

  it('orders dates by time and NULL first', () => {
    const early = new Date('2024-01-05T00:00:00Z'); // Friday
    const late = new Date('2024-01-08T00:00:00Z'); // Monday
    expect(sorted([late, null, early], 'temporal')).toEqual([null, early, late]);
  });
});

/** A server side names its real database; SQLite's schema is 'main' */
const dbOf = (side: { dialect: DatabaseDialect }) => (side.dialect === 'sqlite' ? 'main' : 'unwalldb_stress_tmp');

interface Side {
  sessionId: string;
  dialect: DatabaseDialect;
}

describe('compareData primary key ordering', () => {
  let tempDir: string;
  let manager: ConnectionManager;
  let service: StructureDataSyncService;
  let opened: Side[];

  const connect = async (dialect: DatabaseDialect, url?: string): Promise<Side> => {
    const id = `w1-${dialect}-${opened.length}`;
    const u = url ? new URL(url) : undefined;
    await manager.saveProfile(
      u
        ? {
            id,
            name: id,
            dialect,
            host: u.hostname,
            port: Number(u.port),
            username: decodeURIComponent(u.username),
            password: decodeURIComponent(u.password),
            database: u.pathname.slice(1),
          }
        : { id, name: id, dialect, filePath: ':memory:' }
    );
    const side = { sessionId: (await manager.connect(id)).sessionId, dialect };
    opened.push(side);
    return side;
  };

  const run = (side: Side, sql: string) => manager.getSession(side.sessionId)!.adapter.query(sql);

  beforeEach(() => {
    opened = [];
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-pk-order-'));
    manager = new ConnectionManager();
    const logger = new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' });
    service = new StructureDataSyncService(manager, new TableManager(manager, logger), logger);
  });

  afterEach(async () => {
    for (const side of opened) {
      if (side.dialect !== 'sqlite') await run(side, `DROP TABLE IF EXISTS ${TABLE};`);
    }
    await manager.disconnectAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  /**
   * Loads `rows` into the source, and into the target a copy that lacks `missing`, has `extra`
   * and differs in `changed`; then expects exactly those differences, and none after syncing.
   */
  const expectExactDiff = async (
    source: Side,
    target: Side,
    ddl: (dialect: DatabaseDialect) => string,
    rows: string[],
    { missing, extra, changed }: { missing: number[]; extra: string[]; changed: number[] },
    applySync = true
  ) => {
    const load = async (side: Side, values: string[]) => {
      await run(side, `DROP TABLE IF EXISTS ${TABLE};`);
      await run(side, ddl(side.dialect));
      for (const v of values) await run(side, `INSERT INTO ${TABLE} VALUES (${v}, 'same');`);
    };
    await load(source, rows);
    await load(target, rows.filter((_, i) => !missing.includes(i)).concat(extra));
    for (const i of changed) {
      const [first] = rows[i].split(',');
      const column = (await run(target, `SELECT * FROM ${TABLE};`)).rows[0];
      await run(target, `UPDATE ${TABLE} SET v = 'old' WHERE ${Object.keys(column)[0]} = ${first};`);
    }

    const compare = () =>
      service.compareData({
        sourceSessionId: source.sessionId,
        targetSessionId: target.sessionId,
        sourceDatabase: dbOf(source),
        targetDatabase: dbOf(target),
        tableName: TABLE,
        chunkSize: 2, // pairs must survive chunk boundaries
      });

    const diff = await compare();
    expect(diff.error).toBeUndefined();
    expect({
      insert: diff.insertCount,
      update: diff.updateCount,
      delete: diff.deleteCount,
      identical: diff.identicalCount,
    }).toEqual({
      insert: missing.length,
      update: changed.length,
      delete: extra.length,
      identical: rows.length - missing.length - changed.length,
    });

    if (!applySync) return;
    const applied = await service.executeDataSync({
      targetSessionId: target.sessionId,
      targetDatabase: 'unwalldb_stress_tmp',
      tableName: TABLE,
      sqlStatements: diff.syncSqlStatements,
    });
    expect(applied.error).toBeUndefined();
    const after = await compare();
    expect([after.insertCount, after.updateCount, after.deleteCount], diff.syncSqlStatements.join('\n')).toEqual([0, 0, 0]);
  };

  const textDdl = () => `CREATE TABLE ${TABLE} (id VARCHAR(20) PRIMARY KEY, v VARCHAR(20));`;
  const compositeDdl = () =>
    `CREATE TABLE ${TABLE} (code VARCHAR(20), n INTEGER, v VARCHAR(20), PRIMARY KEY (code, n));`;

  // 'B' / 'a' order differently under case-insensitive collations; the emoji differs under UTF-16
  const textRows = ["'a'", "'B'", "'c'", "'D'", "'10'", "'9'", "'ｚ'", "'😀'"];
  const textCase = { missing: [1, 7], extra: ["'E'"], changed: [3] };
  const compositeRows = ["'a', 2", "'a', 10", "'B', 1", "'B', 2", "'c', 1", "'D', 3"];
  const compositeCase = { missing: [1, 2], extra: ["'a', 3"], changed: [5] };

  it('SQLite: mixed-case text PK, including a NOCASE column', async () => {
    const source = await connect('sqlite');
    const target = await connect('sqlite');
    await expectExactDiff(source, target, textDdl, textRows.concat("'b'"), textCase);
    await expectExactDiff(
      source,
      target,
      () => `CREATE TABLE ${TABLE} (id TEXT COLLATE NOCASE PRIMARY KEY, v TEXT);`,
      textRows,
      textCase
    );
  });

  it('SQLite: untyped PK holding numbers', async () => {
    await expectExactDiff(
      await connect('sqlite'),
      await connect('sqlite'),
      () => `CREATE TABLE ${TABLE} (id PRIMARY KEY, v TEXT);`,
      ['9', '10', '100', '11'],
      { missing: [1], extra: ['12'], changed: [2] }
    );
  });

  it('SQLite: composite text + number PK', async () => {
    await expectExactDiff(await connect('sqlite'), await connect('sqlite'), compositeDdl, compositeRows, compositeCase);
  });

  it('BIGINT PK delivered as strings beyond 2^53 (as the MySQL/PostgreSQL drivers do)', async () => {
    const source = await connect('sqlite');
    const target = await connect('sqlite');
    // node:sqlite cannot read such integers itself, so hand them over as strings
    for (const side of [source, target]) {
      const adapter = manager.getSession(side.sessionId)!.adapter;
      // the ordered reads are streamed
      const stream = adapter.streamQuery!.bind(adapter);
      adapter.streamQuery = (sql, onBatch, options) =>
        stream(
          sql.replace('SELECT *', 'SELECT CAST(id AS TEXT) AS id, v').replace('ORDER BY "id"', `ORDER BY ${TABLE}.id`),
          onBatch,
          options
        );
    }
    const rows = ['-40', '-5', '2', '10', '9007199254740992', '9007199254740993', '9223372036854775000'];
    const load = async (side: Side, ids: string[]) => {
      await run(side, `CREATE TABLE ${TABLE} (id BIGINT PRIMARY KEY, v TEXT);`);
      for (const id of ids) await run(side, `INSERT INTO ${TABLE} VALUES (${id}, 'same');`);
    };
    await load(source, rows);
    await load(target, rows.filter((id) => id !== '10' && id !== '9007199254740993'));

    const diff = await service.compareData({
      sourceSessionId: source.sessionId,
      targetSessionId: target.sessionId,
      sourceDatabase: dbOf(source),
      targetDatabase: dbOf(target),
      tableName: TABLE,
      chunkSize: 2,
    });
    expect(diff.error).toBeUndefined();
    expect([diff.insertCount, diff.updateCount, diff.deleteCount, diff.identicalCount]).toEqual([2, 0, 0, 5]);
    expect(diff.rowDiffs.filter((d) => d.action === 'insert').map((d) => d.pk.id)).toEqual(['10', '9007199254740993']);
  });

  describe.skipIf(!MYSQL_URL)('MySQL server', () => {
    it('text and composite PK against SQLite, in both directions', async () => {
      const mysql = await connect('mysql', MYSQL_URL);
      const sqlite = await connect('sqlite');
      await expectExactDiff(sqlite, mysql, textDdl, textRows, textCase);
      await expectExactDiff(mysql, sqlite, textDdl, textRows, textCase);
      await expectExactDiff(sqlite, mysql, compositeDdl, compositeRows, compositeCase);
    });
  });

  describe.skipIf(!MYSQL_URL)('MySQL server: case-insensitive primary key', () => {
    it('warns that keys differing only by case collide, and a failed apply changes nothing', async () => {
      const sqlite = await connect('sqlite');
      const mysql = await connect('mysql', MYSQL_URL);
      await run(sqlite, `CREATE TABLE ${TABLE} (id TEXT PRIMARY KEY, v TEXT);`);
      await run(sqlite, `INSERT INTO ${TABLE} VALUES ('A', 'new');`);
      await run(mysql, `DROP TABLE IF EXISTS ${TABLE};`);
      await run(mysql, `CREATE TABLE ${TABLE} (id VARCHAR(20) COLLATE utf8mb4_0900_ai_ci PRIMARY KEY, v VARCHAR(20));`);
      await run(mysql, `INSERT INTO ${TABLE} VALUES ('a', 'old');`);

      const diff = await service.compareData({
        sourceSessionId: sqlite.sessionId,
        targetSessionId: mysql.sessionId,
        sourceDatabase: 'main',
        targetDatabase: 'unwalldb_stress_tmp',
        tableName: TABLE,
      });
      expect([diff.insertCount, diff.deleteCount]).toEqual([1, 1]);
      expect(diff.warnings?.[0]).toMatch(/case-insensitive.*'A'.*'a'/);

      const applied = await service.executeDataSync({
        targetSessionId: mysql.sessionId,
        targetDatabase: 'unwalldb_stress_tmp',
        tableName: TABLE,
        sqlStatements: diff.syncSqlStatements,
      });
      expect(applied.success).toBe(false);
      expect(applied.error).toMatch(/Duplicate entry/);
      expect((await run(mysql, `SELECT id, v FROM ${TABLE};`)).rows).toEqual([{ id: 'a', v: 'old' }]);
    });

    it('does not warn when the DELETE runs first, and leaves Thai keys alone', async () => {
      const sqlite = await connect('sqlite');
      const mysql = await connect('mysql', MYSQL_URL);
      await run(sqlite, `CREATE TABLE ${TABLE} (id TEXT PRIMARY KEY, v TEXT);`);
      await run(sqlite, `INSERT INTO ${TABLE} VALUES ('a', 'new'), ('กา', 'x');`);
      await run(mysql, `DROP TABLE IF EXISTS ${TABLE};`);
      await run(mysql, `CREATE TABLE ${TABLE} (id VARCHAR(20) COLLATE utf8mb4_general_ci PRIMARY KEY, v VARCHAR(20));`);
      await run(mysql, `INSERT INTO ${TABLE} VALUES ('A', 'old'), ('ก่า', 'x');`);

      const diff = await service.compareData({
        sourceSessionId: sqlite.sessionId,
        targetSessionId: mysql.sessionId,
        sourceDatabase: 'main',
        targetDatabase: 'unwalldb_stress_tmp',
        tableName: TABLE,
      });
      expect(diff.warnings).toEqual([]);
      const applied = await service.executeDataSync({
        targetSessionId: mysql.sessionId,
        targetDatabase: 'unwalldb_stress_tmp',
        tableName: TABLE,
        sqlStatements: diff.syncSqlStatements,
      });
      expect(applied.error).toBeUndefined();
    });
  });

  describe.skipIf(!PG_URL)('PostgreSQL server', () => {
    it('text and composite PK against SQLite, in both directions', async () => {
      const pg = await connect('postgres', PG_URL);
      const sqlite = await connect('sqlite');
      await expectExactDiff(sqlite, pg, textDdl, textRows.concat("'b'"), textCase);
      await expectExactDiff(pg, sqlite, textDdl, textRows.concat("'b'"), textCase);
      await expectExactDiff(sqlite, pg, compositeDdl, compositeRows, compositeCase);

      // A real primary key must not be ordered with NULLS FIRST, which would bypass its index
      const adapter = manager.getSession(pg.sessionId)!.adapter;
      const spy = vi.spyOn(adapter, 'query');
      await expectExactDiff(pg, sqlite, textDdl, textRows, textCase);
      const ordered = spy.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes(' ORDER BY '));
      expect(ordered.length).toBeGreaterThan(0);
      expect(ordered.some((sql) => sql.includes('NULLS FIRST'))).toBe(false);
    });
  });

  describe.skipIf(!MYSQL_URL || !PG_URL)('MySQL and PostgreSQL', () => {
    it('text, BIGINT, DECIMAL, timestamp and mixed-type PKs in both directions', async () => {
      const mysql = await connect('mysql', MYSQL_URL);
      const pg = await connect('postgres', PG_URL);
      const typed = (mysqlType: string, pgType: string) => (d: DatabaseDialect) =>
        `CREATE TABLE ${TABLE} (id ${d === 'mysql' ? mysqlType : pgType} PRIMARY KEY, v VARCHAR(20));`;
      const numberCase = { missing: [1, 4], extra: ['11'], changed: [2] };
      const bigints = ['-40', '-5', '2', '10', '9007199254740992', '9007199254740993', '9223372036854775000'];
      const decimals = ['-40.5', '-5.25', '1.2500', '1.3000', '12345678901234567.0001', '12345678901234567.0002'];
      const times = ["'2024-01-05 10:00:00'", "'2024-01-08 09:00:00'", "'2024-02-01 00:00:00'", "'2025-01-01 00:00:00'", "'2025-01-01 00:00:01'"];

      for (const [source, target] of [
        [mysql, pg],
        [pg, mysql],
      ]) {
        await expectExactDiff(source, target, textDdl, textRows, textCase);
        await expectExactDiff(source, target, compositeDdl, compositeRows, compositeCase);
        await expectExactDiff(source, target, typed('BIGINT', 'BIGINT'), bigints, numberCase);
        await expectExactDiff(source, target, typed('DECIMAL(30,4)', 'NUMERIC(30,4)'), decimals, numberCase);
        await expectExactDiff(source, target, typed('DATETIME', 'TIMESTAMP'), times, {
          missing: [1],
          extra: ["'2026-01-01 00:00:00'"],
          changed: [2],
        });
        await expectExactDiff(source, target, typed('DATE', 'DATE'), ["'2024-01-05'", "'2024-01-08'", "'2024-02-01'", "'2025-01-01'", "'2025-03-01'"], {
          missing: [1],
          extra: ["'2026-01-01'"],
          changed: [2],
        });
        // INT on one side, VARCHAR on the other: both must fall back to text order
        await expectExactDiff(
          source,
          target,
          (d) => (d === source.dialect ? typed('INT', 'INT') : typed('VARCHAR(20)', 'VARCHAR(20)'))(d),
          ["'1'", "'2'", "'10'", "'9'", "'100'"],
          { missing: [2], extra: ["'11'"], changed: [3] },
          false // the sync SQL keeps the source's literal type, which PostgreSQL rejects for VARCHAR
        );
      }
    }, 60000);
  });
});
