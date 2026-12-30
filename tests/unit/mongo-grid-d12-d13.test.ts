// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { Binary, Decimal128, Long, MongoClient, ObjectId, UUID } from 'mongodb';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { TableManager } from '../../src/main/services/table/table-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { resolveRowKey } from '../../src/shared/types/table';

const url = process.env.UNWALLDB_TEST_MONGO_URL;
const DB = 'unwalldb_r4_x';
const APP_DB = 'unwalldb_r4_app';

describe.skipIf(!url)('MongoDB: table grid and auth database', () => {
  let tempDir: string;
  let raw: MongoClient;
  let manager: ConnectionManager;
  let tables: TableManager;
  let sessionId: string;
  const ids = [new ObjectId(), new ObjectId(), new ObjectId()];

  /** A profile the way the connection dialog saves it: host, port, user; no URI */
  const hostProfile = (database: string, username?: string) => {
    const parsed = new URL(url!);
    return {
      id: '',
      dialect: 'mongodb' as const,
      host: parsed.hostname,
      port: Number(parsed.port),
      database,
      username: username ?? decodeURIComponent(parsed.username),
    };
  };
  const password = () => decodeURIComponent(new URL(url!).password);

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-mongo-grid-'));
    raw = await new MongoClient(url!).connect();
    for (const name of [DB, APP_DB]) await raw.db(name).dropDatabase();
    await raw.db(DB).collection('items').insertMany([
      {
        _id: ids[1],
        n: 2,
        when: new Date('2026-01-02T03:04:05Z'),
        big: Long.fromString('9007199254740993'),
        price: Decimal128.fromString('12.50'),
        data: new Binary(Buffer.from([1, 255])),
        nested: { ref: ids[0], list: [ids[2]] },
      },
      { _id: ids[0], n: 1, only: 'first' },
      { _id: ids[2], n: 3 },
    ]);
    await raw.db(DB).collection<{ _id: { a: number } }>('compound').insertMany([{ _id: { a: 1 } }, { _id: { a: 2 } }]);
    manager = new ConnectionManager({ profileStore: new ProfileStore({ storageDir: tempDir }) });
    tables = new TableManager(manager, new HistoryLogger({ logDirectory: tempDir }));
    const id = await manager.saveProfile({ ...hostProfile(''), id: 'grid', name: 'grid', host: url!, username: '' });
    sessionId = (await manager.connect(id)).sessionId;
  });

  afterAll(async () => {
    await manager?.disconnectAll();
    for (const name of [DB, APP_DB]) {
      await raw?.db(name).command({ dropAllUsersFromDatabase: 1 });
      await raw?.db(name).dropDatabase();
    }
    await raw?.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const query = (extra: object = {}) => tables.queryTableData({ sessionId, database: DB, table: 'items', ...extra });

  it('shows documents as values that survive IPC', async () => {
    const result = await query();
    const rows = structuredClone(result.rows);

    expect(result.totalRowCount).toBe(3);
    expect(rows.map((r) => r._id)).toEqual(ids.map(String));
    expect(result.columns.map((c) => c.name)).toEqual(['_id', 'n', 'only', 'when', 'big', 'price', 'data', 'nested']);
    expect(result.primaryKeys).toEqual(['_id']);
    expect(rows[1]).toMatchObject({
      when: new Date('2026-01-02T03:04:05Z'),
      big: '9007199254740993',
      price: '12.50',
      nested: { ref: String(ids[0]), list: [String(ids[2])] },
    });
    expect(Array.from(rows[1].data)).toEqual([1, 255]);
  });

  it('pages and sorts', async () => {
    const first = await query({ limit: 2, orderBy: [{ column: 'n', direction: 'DESC' }] });
    const second = await query({ limit: 2, page: 2, orderBy: [{ column: 'n', direction: 'DESC' }] });

    expect(first.rows.map((r) => r.n)).toEqual([3, 2]);
    expect(first.hasMore).toBe(true);
    expect(second.rows.map((r) => r.n)).toEqual([1]);
    expect(second.hasMore).toBe(false);
    expect(second.totalRowCount).toBe(3);
    expect((await query({ limit: 0 })).rows).toHaveLength(3);
  });

  it('gives documents with an object _id distinct row keys', async () => {
    const result = await query({ table: 'compound' });
    const keys = result.rows.map((row, i) => resolveRowKey(row, result.primaryKeys, i));
    expect(new Set(keys).size).toBe(2);
  });

  it('shows a UUID, binary or date _id as text', async () => {
    await raw.db(DB).collection<{ _id: any }>('keys').insertMany([
      { _id: new UUID('12345678-1234-4234-8234-123456789abc') },
      { _id: new Binary(Buffer.from([1, 255])) },
      { _id: new Date('2026-01-02T03:04:05Z') },
    ]);
    const result = await query({ table: 'keys' });
    expect(result.rows.map((r) => r._id).sort()).toEqual([
      '01ff',
      '12345678-1234-4234-8234-123456789abc',
      '2026-01-02T03:04:05.000Z',
    ]);
  });

  it('refuses a filter or search rather than ignoring it', async () => {
    const message = 'Filtering MongoDB collections in the grid is not supported yet';
    await expect(query({ filters: [{ column: 'n', operator: '=', value: '1' }] })).rejects.toThrow(message);
    await expect(query({ searchQuery: 'first' })).rejects.toThrow(message);
  });

  it('signs in an admin user when the profile database is another one', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const result = await manager.testConnection({ ...hostProfile(DB), name: 'root' }, password());
      expect(result.error).toBeUndefined();
      expect(log.mock.calls.join()).toContain('authSource=admin');
      expect(log.mock.calls.join()).not.toContain(password());
    } finally {
      log.mockRestore();
    }
  });

  it('still signs in a user made in the profile database, and reports the first failure', async () => {
    await raw.db(APP_DB).command({ createUser: 'unwalldb_r4_user', pwd: 'r4-secret', roles: ['readWrite'] });
    const profile = { ...hostProfile(APP_DB, 'unwalldb_r4_user'), name: 'app' };

    expect((await manager.testConnection(profile, 'r4-secret')).error).toBeUndefined();
    expect((await manager.testConnection(profile, 'wrong')).error).toMatch(/authentication failed/i);
  });
});
