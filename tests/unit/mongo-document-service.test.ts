// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { BSON, Binary, Decimal128, Double, Int32, Long, MongoClient, ObjectId, UUID } from 'mongodb';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { MongoDocumentService } from '../../src/main/services/table/mongo-document-service';

const url = process.env.CRAFTDB_TEST_MONGO_URL;
const DB = 'craftdb_r4_docs';

describe.skipIf(!url)('MongoDB document service', () => {
  let tempDir: string;
  let raw: MongoClient;
  let manager: ConnectionManager;
  let service: MongoDocumentService;
  let sessionId: string;
  let readOnlySessionId: string;
  const id = new ObjectId();

  const typed = () => ({
    _id: id,
    name: 'Ann',
    int: new Int32(1),
    smallLong: Long.fromNumber(5),
    bigLong: Long.fromString('9007199254740993'),
    wholeDouble: new Double(5),
    fraction: new Double(2.5),
    price: Decimal128.fromString('12.50'),
    when: new Date('2026-01-02T03:04:05.006Z'),
    old: new Date('1960-01-01T00:00:00Z'),
    uuid: new UUID(),
    bytes: new Binary(Buffer.from([1, 255])),
    nested: { list: [new ObjectId(), { deep: Long.fromNumber(7) }], '2': 'b', a: 'c' },
  });

  const target = () => ({ sessionId, database: DB, collection: 'items' });
  /** The stored document with its BSON types, as canonical Extended JSON */
  const stored = async (filter: object = { _id: id }) => {
    const doc = await raw.db(DB).collection('items').findOne(filter, { promoteValues: false, bsonRegExp: true });
    return doc && BSON.EJSON.serialize(doc, { relaxed: false });
  };
  const load = async (options: object = {}) => {
    const result = await service.find({ ...target(), skip: 0, limit: 50, ...options });
    expect(result.error).toBeUndefined();
    return result;
  };

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'craftdb-mongo-docs-'));
    raw = await new MongoClient(url!).connect();
    manager = new ConnectionManager({ profileStore: new ProfileStore({ storageDir: tempDir }) });
    service = new MongoDocumentService(manager, new HistoryLogger({ logDirectory: tempDir }));
    const open = async (name: string, extra: object) =>
      (await manager.connect(await manager.saveProfile({ id: name, name, dialect: 'mongodb', host: url!, ...extra })))
        .sessionId;
    sessionId = await open('rw', {});
    readOnlySessionId = await open('ro', { readOnly: true });
  });

  beforeEach(async () => {
    await raw.db(DB).dropDatabase();
    await raw.db(DB).collection('items').insertOne(typed());
  });

  afterAll(async () => {
    await manager?.disconnectAll();
    await raw?.db(DB).dropDatabase();
    await raw?.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('keeps every type when one field is edited', async () => {
    const before = await stored();
    const [doc] = (await load()).documents;
    const edited = doc.text.replace('"Ann"', '"Bob"');
    expect(edited).not.toBe(doc.text);

    expect(await service.replace({ ...target(), original: doc.text, text: edited })).toEqual({ success: true });
    expect(await stored()).toEqual({ ...before, name: 'Bob' });
  });

  it('shows Int32 and fractions as plain numbers, and keeps wrappers where the type would be lost', async () => {
    const shown = JSON.parse((await load()).documents[0].text);
    expect(shown).toMatchObject({
      int: 1,
      fraction: 2.5,
      smallLong: { $numberLong: '5' },
      wholeDouble: { $numberDouble: '5.0' },
      when: { $date: '2026-01-02T03:04:05.006Z' },
    });
  });

  it('refuses to save over a document changed since it was loaded, or deleted', async () => {
    const [doc] = (await load()).documents;
    const save = () => service.replace({ ...target(), original: doc.text, text: doc.text.replace('"Ann"', '"Bob"') });

    await raw.db(DB).collection('items').updateOne({ _id: id }, { $set: { added: 1 } });
    expect((await save()).error).toMatch(/changed by someone else/i);
    expect(await stored()).toHaveProperty('name', 'Ann');

    await raw.db(DB).collection('items').deleteOne({ _id: id });
    expect((await save()).error).toMatch(/no longer exists/i);
    expect(await stored()).toBeNull();
  });

  it('refuses a changed _id and invalid JSON', async () => {
    const [doc] = (await load()).documents;
    const changed = doc.text.replace(String(id), String(new ObjectId()));
    expect((await service.replace({ ...target(), original: doc.text, text: changed })).error).toMatch(/_id/);
    expect((await service.insert({ ...target(), text: '{ nope' })).error).toBeTruthy();
    expect((await service.insert({ ...target(), text: '[1]' })).error).toMatch(/object/i);
    expect(await raw.db(DB).collection('items').countDocuments()).toBe(1);
  });

  it('adds with the types written, reports a duplicate _id, and deletes by _id', async () => {
    const text = '{ "_id": "new", "whole": 5, "fraction": 5.5, "long": { "$numberLong": "8" } }';
    expect(await service.insert({ ...target(), text })).toEqual({ success: true });
    expect(await stored({ _id: 'new' })).toEqual({
      _id: 'new',
      whole: { $numberInt: '5' },
      fraction: { $numberDouble: '5.5' },
      long: { $numberLong: '8' },
    });
    expect((await service.insert({ ...target(), text })).error).toMatch(/duplicate/i);
    // the server's message quotes the value, so it stays out of the log
    await expect.poll(() => fs.readFileSync(path.join(tempDir, 'LogHistory.txt'), 'utf8')).toContain('failed (11000)');
    expect(fs.readFileSync(path.join(tempDir, 'LogHistory.txt'), 'utf8')).not.toContain('dup key');

    const ids = (await load()).documents.map((d) => d.id);
    expect(await service.delete({ ...target(), ids })).toEqual({ success: true, deleted: 2 });
    expect(await raw.db(DB).collection('items').countDocuments()).toBe(0);
  });

  it('filters with $oid and $date, sorts, pages and counts', async () => {
    await raw.db(DB).collection('items').insertMany([1, 2, 3].map((age) => ({ age })));

    const byId = await load({ filter: `{ "_id": { "$oid": "${id}" } }` });
    expect(byId.documents).toHaveLength(1);
    expect(byId).toMatchObject({ total: 1, isEstimate: false });
    expect((await load({ filter: '{ "when": { "$gt": { "$date": "2026-01-01T00:00:00Z" } } }' })).total).toBe(1);

    const page = await load({ filter: '{ "age": { "$gt": 0 } }', sort: '{ "age": -1 }', limit: 2 });
    expect(page.documents.map((d) => JSON.parse(d.text).age)).toEqual([3, 2]);
    expect(page).toMatchObject({ total: 3, hasMore: true });

    expect(await load()).toMatchObject({ total: 4, isEstimate: true, hasMore: false });
    expect((await service.find({ ...target(), filter: '{ "a": { "$nope": 1 } }', skip: 0, limit: 5 })).error).toMatch(
      /nope/
    );
  });

  it('refuses every write on a read-only profile', async () => {
    const readOnly = { ...target(), sessionId: readOnlySessionId };
    const before = await stored();
    const [doc] = (await load({ sessionId: readOnlySessionId })).documents;
    for (const result of [
      await service.insert({ ...readOnly, text: '{}' }),
      await service.replace({ ...readOnly, original: doc.text, text: doc.text.replace('"Ann"', '"Bob"') }),
      await service.delete({ ...readOnly, ids: [doc.id] }),
    ]) {
      expect(result.error).toMatch(/read-only/i);
    }
    expect(await stored()).toEqual(before);
    expect(await raw.db(DB).collection('items').countDocuments()).toBe(1);
  });
});
