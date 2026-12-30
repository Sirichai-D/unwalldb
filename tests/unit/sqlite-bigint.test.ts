// @vitest-environment node
/** D11: SQLite INTEGER values beyond 2^53 are read and saved digit for digit. Uses a real temp database. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { TableManager } from '../../src/main/services/table/table-manager';

describe('SQLite 64-bit integers', () => {
  let tempDir: string;
  let manager: ConnectionManager;
  let tables: TableManager;
  let sessionId: string;
  const adapter = () => manager.getSession(sessionId)!.adapter;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-bigint-'));
    const file = path.join(tempDir, 'big.sqlite');
    manager = new ConnectionManager();
    tables = new TableManager(manager, new HistoryLogger({ logDirectory: tempDir, logFileName: 'LogHistory.txt' }));
    await manager.saveProfile({ id: 'r2-bigint', name: 'r2-bigint', dialect: 'sqlite', database: file, filePath: file });
    sessionId = (await manager.connect('r2-bigint')).sessionId;
    await adapter().query('CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER, r REAL)');
    await adapter().query('INSERT INTO t VALUES (1, 9007199254740993, 1.5)');
    await adapter().query('INSERT INTO t VALUES (9007199254740993, -9223372036854775808, 2)');
  });

  afterEach(async () => {
    await manager.disconnectAll();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const expected = [
    { id: 1, n: '9007199254740993', r: 1.5 },
    { id: '9007199254740993', n: '-9223372036854775808', r: 2 },
  ];

  it('reads big values as strings and safe ones as numbers', async () => {
    expect((await adapter().query('SELECT * FROM t ORDER BY id')).rows).toEqual(expected);
    expect((await adapter().query('WITH x AS (SELECT * FROM t) SELECT * FROM x ORDER BY id')).rows).toEqual(expected);
    const streamed: any[] = [];
    await adapter().streamQuery!('SELECT * FROM t ORDER BY id', async (batch) => {
      streamed.push(...batch);
    });
    expect(streamed).toEqual(expected);
  });

  it('reports insertId and affectedRows of a big rowid', async () => {
    const res = await adapter().query('INSERT INTO t (id, n) VALUES (9007199254740995, 1)');
    expect(res.insertId).toBe('9007199254740995');
    expect(res.affectedRows).toBe(1);
    expect((await adapter().query('INSERT INTO t (id, n) VALUES (2, 1)')).insertId).toBe(2);
  });

  it('saves grid edits of big values and big primary keys exactly', async () => {
    const result = await tables.applyTableChanges({
      sessionId,
      database: 'main',
      table: 't',
      operations: [
        { kind: 'update', primaryKeyValues: { id: 1 }, oldValues: expected[0], changes: { n: '9007199254740995' } },
        { kind: 'update', primaryKeyValues: { id: '9007199254740993' }, oldValues: expected[1], changes: { r: 3 } },
      ],
    });
    expect(result.error).toBeUndefined();
    const page = await tables.queryTableData({ sessionId, database: 'main', table: 't', orderBy: [{ column: 'id', direction: 'ASC' }] });
    expect(page.rows).toEqual([
      { id: 1, n: '9007199254740995', r: 1.5 },
      { id: '9007199254740993', n: '-9223372036854775808', r: 3 },
    ]);
  });
});
