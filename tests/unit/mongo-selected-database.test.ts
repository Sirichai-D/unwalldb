// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { QueryExecutor } from '../../src/main/services/query/query-executor';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';

const url = process.env.UNWALLDB_TEST_MONGO_URL;
const A = 'unwalldb_r3_a'; // the profile's database
const B = 'unwalldb_r3_b'; // the one selected in the UI

describe.skipIf(!url)('MongoDB: commands go to the selected database', () => {
  let tempDir: string;
  let raw: MongoClient;
  let manager: ConnectionManager;
  let executor: QueryExecutor;
  let sessionId: string;
  let readOnlySessionId: string;

  const names = async (database: string) =>
    (await raw.db(database).collection('items').find().sort({ n: 1 }).toArray()).map((d) => d.name);

  const run = async (command: object, extra: { editorId?: string; sessionId?: string } = {}) => {
    const response = await executor.execute({ sessionId, database: B, sql: JSON.stringify(command), ...extra });
    expect(response.error).toBeUndefined();
    return response;
  };

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwalldb-mongo-db-'));
    raw = await new MongoClient(url!).connect();
    manager = new ConnectionManager({ profileStore: new ProfileStore({ storageDir: tempDir }) });
    executor = new QueryExecutor(manager, new HistoryLogger({ logDirectory: tempDir }));
    const profile = { dialect: 'mongodb' as const, host: url!, database: A };
    const open = async (id: string, extra: object) =>
      (await manager.connect(await manager.saveProfile({ ...profile, id, name: id, ...extra }))).sessionId;
    sessionId = await open('rw', {});
    readOnlySessionId = await open('ro', { readOnly: true });
  });

  beforeEach(async () => {
    for (const database of [A, B]) {
      await raw.db(database).dropDatabase();
      await raw.db(database).collection('items').insertOne({ n: 1, name: `in ${database}` });
    }
  });

  afterAll(async () => {
    await manager?.disconnectAll();
    for (const database of [A, B]) await raw?.db(database).dropDatabase();
    await raw?.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    ['without a tab', {}],
    ['on an editor tab', { editorId: 'tab-1' }],
  ])('insert, delete and drop change only the selected database, %s', async (_case, extra) => {
    await run({ insert: 'items', documents: [{ n: 2, name: 'added' }] }, extra);
    expect(await names(B)).toEqual([`in ${B}`, 'added']);

    await run({ delete: 'items', deletes: [{ q: { n: 1 }, limit: 0 }] }, extra);
    expect(await names(B)).toEqual(['added']);

    await run({ drop: 'items' }, extra);
    expect(await raw.db(B).listCollections().toArray()).toEqual([]);
    expect(await names(A)).toEqual([`in ${A}`]);
  });

  it('reads the selected database, in the editor and when streaming', async () => {
    const response = await run({ find: 'items' });
    expect(response.results[0].rows.map((r: any) => r.name)).toEqual([`in ${B}`]);

    const streamed: any[] = [];
    await manager
      .getSessionFor(sessionId, B)!
      .adapter.streamQuery!(JSON.stringify({ find: 'items' }), (rows) => void streamed.push(...rows));
    expect(streamed.map((r) => r.name)).toEqual([`in ${B}`]);
  });

  it('still blocks writes of a read-only profile on another database', async () => {
    const session = manager.getSessionFor(readOnlySessionId, B)!;
    await expect(session.adapter.query(JSON.stringify({ drop: 'items' }))).rejects.toThrow('Read-Only');
    expect(await names(B)).toEqual([`in ${B}`]);
  });

  it('keeps the shared connection open when the view of one database is disconnected', async () => {
    const view = manager.getSessionFor(sessionId, B)!.adapter;
    expect(view).not.toBe(manager.getSession(sessionId)!.adapter);
    await view.disconnect();

    await run({ ping: 1 });
    expect(await manager.getSession(sessionId)!.adapter.ping()).toBe(true);
  });
});
