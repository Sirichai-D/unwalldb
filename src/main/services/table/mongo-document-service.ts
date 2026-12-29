/**
 * MongoDB document view: find, insert, replace and delete whole documents.
 *
 * Text is canonical Extended JSON, so a saved document keeps its BSON types, with three
 * exceptions that stay exact and read better: Int32 and fractional doubles are plain numbers,
 * and a date from 1970 on is { "$date": "<ISO>" }.
 */
import { BSON } from 'mongodb';
import type { ConnectionManager } from '../connection/connection-manager';
import type { MongoAdapter } from '../connection/adapters/mongo-adapter';
import { HistoryLogger } from '../logger/history-logger';
import type {
  MongoDocument,
  MongoFindOptions,
  MongoFindResult,
  MongoTarget,
  MongoWriteResult,
} from '../../../shared/types/mongo-document';

const COUNT_TIMEOUT_MS = 5000;
const MAX_DATE_MS = 253402300799999; // year 9999
/** Keeps what the server stored apart: Int32, Double and Long would all become numbers */
const AS_STORED = { promoteValues: false, bsonRegExp: true } as const;

function simplify(value: any): any {
  if (Array.isArray(value)) return value.map(simplify);
  if (value === null || typeof value !== 'object') return value;
  const keys = Object.keys(value);
  if (keys.length === 1) {
    if (keys[0] === '$numberInt') return Number(value.$numberInt);
    if (keys[0] === '$numberDouble') {
      const number = Number(value.$numberDouble);
      // a whole or non-finite double written plainly would be saved as another type
      return Number.isFinite(number) && !Number.isInteger(number) ? number : value;
    }
    if (keys[0] === '$date') {
      const ms = Number(value.$date?.$numberLong);
      return ms >= 0 && ms <= MAX_DATE_MS ? { $date: new Date(ms).toISOString() } : value;
    }
  }
  return Object.fromEntries(keys.map((key) => [key, simplify(value[key])]));
}

const format = (document: any): string =>
  JSON.stringify(simplify(BSON.EJSON.serialize(document, { relaxed: false })), null, 2);

/** Empty for a document without _id (a view can leave it out): it cannot be addressed */
const idText = (id: unknown): string =>
  id === undefined ? '' : JSON.stringify(BSON.EJSON.serialize({ id }, { relaxed: false }).id);

/** Extended JSON text as BSON values; only an object will do */
function parseObject(text: string, what: string): Record<string, any> {
  let value: any;
  try {
    value = BSON.EJSON.parse(text, { relaxed: false });
  } catch (err: any) {
    throw new Error(`${what} is not valid JSON: ${err.message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value._bsontype) {
    throw new Error(`${what} must be a JSON object`);
  }
  return value;
}

export class MongoDocumentService {
  constructor(
    private readonly connectionManager: ConnectionManager,
    private readonly historyLogger: HistoryLogger = new HistoryLogger()
  ) {}

  private session(target: MongoTarget) {
    const session = this.connectionManager.getSessionFor(target.sessionId, target.database);
    if (!session) throw new Error(`Invalid session ID: ${target.sessionId}`);
    if (session.profile.dialect !== 'mongodb') throw new Error('Not a MongoDB connection');
    return session;
  }

  private collection(target: MongoTarget, forWriting = false) {
    return (this.session(target).adapter as unknown as Pick<MongoAdapter, 'collection'>).collection(
      target.collection,
      forWriting
    );
  }

  public async find(options: MongoFindOptions): Promise<MongoFindResult> {
    try {
      const collection = this.collection(options);
      const filter = options.filter?.trim() ? parseObject(options.filter, 'Filter') : {};
      // plain numbers: the server wants 1 or -1, not wrapped values
      const sort = new Map<string, any>(Object.entries(options.sort?.trim() ? JSON.parse(options.sort) : {}));
      if (!sort.has('_id')) sort.set('_id', 1);
      const maxTimeMS = this.session(options).profile.queryTimeoutMs || undefined;
      const filtered = Object.keys(filter).length > 0;

      const [found, total] = await Promise.all([
        collection
          .find(filter, { ...AS_STORED, sort, skip: options.skip, limit: options.limit + 1, maxTimeMS, allowDiskUse: true })
          .toArray(),
        // a count that fails (a view has no estimate) must not hide the documents
        (filtered
          ? collection.countDocuments(filter, { maxTimeMS: COUNT_TIMEOUT_MS })
          : collection.estimatedDocumentCount({ maxTimeMS: COUNT_TIMEOUT_MS })
        ).catch(() => undefined),
      ]);

      const documents: MongoDocument[] = found
        .slice(0, options.limit)
        .map((document) => ({ id: idText(document._id), text: format(document) }));
      return { success: true, documents, total, isEstimate: !filtered, hasMore: found.length > options.limit };
    } catch (err: any) {
      return { success: false, documents: [], hasMore: false, error: err.message };
    }
  }

  public insert(payload: MongoTarget & { text: string }): Promise<MongoWriteResult> {
    return this.write('MONGO_INSERT', payload, async (collection) => {
      const reply = await collection.insertOne(parseObject(payload.text, 'Document'));
      return { detail: idText(reply.insertedId) };
    });
  }

  public replace(payload: MongoTarget & { original: string; text: string }): Promise<MongoWriteResult> {
    return this.write('MONGO_REPLACE', payload, async (collection) => {
      const original = parseObject(payload.original, 'Loaded document');
      const next = parseObject(payload.text, 'Document');
      const id = idText(original._id);
      if (next._id !== undefined && idText(next._id) !== id) {
        throw new Error('The _id of a document cannot be changed. Add a new document instead.');
      }
      const filter = { _id: { $eq: original._id } };
      // Compared as text read the same way as when it was loaded. A match on the whole document in the
      // filter would be atomic, but fails for documents whose keys a JS object reorders ("2" before "a").
      const current = await collection.findOne(filter, AS_STORED);
      const gone = new Error('The document no longer exists. Reload and retry.');
      if (!current) throw gone;
      if (format(current) !== payload.original) {
        throw new Error('The document was changed by someone else. Reload and retry.');
      }
      const reply = await collection.replaceOne(filter, next);
      if (reply.matchedCount !== 1) throw gone;
      return { detail: id };
    });
  }

  public delete(payload: MongoTarget & { ids: string[] }): Promise<MongoWriteResult> {
    return this.write('MONGO_DELETE', payload, async (collection) => {
      const ids = payload.ids.map((id) => BSON.EJSON.parse(`{"id":${id}}`, { relaxed: false }).id);
      const reply = await collection.deleteMany({ _id: { $in: ids } });
      return { detail: payload.ids.join(', '), deleted: reply.deletedCount };
    });
  }

  /** Runs one write and logs the operation and _id, never the document itself */
  private async write(
    action: string,
    target: MongoTarget,
    run: (collection: ReturnType<MongoAdapter['collection']>) => Promise<{ detail: string; deleted?: number }>
  ): Promise<MongoWriteResult> {
    const startTime = performance.now();
    let detail = '';
    let result: MongoWriteResult;
    try {
      const done = await run(this.collection(target, true));
      detail = done.detail;
      result = { success: true, ...(done.deleted !== undefined ? { deleted: done.deleted } : {}) };
    } catch (err: any) {
      // not the message: a duplicate key or a parse error quotes the document
      detail = `failed (${err.code ?? err.name})`;
      result = { success: false, error: err.message };
    }
    const profile = this.connectionManager.getSession(target.sessionId)?.profile;
    this.historyLogger.append({
      action,
      database: target.database,
      environment: profile?.environment || 'development',
      user: profile?.username || 'operator',
      dialect: 'mongodb',
      status: result.success ? 'SUCCESS' : 'ERROR',
      executionTimeMs: Math.round(performance.now() - startTime),
      details: `Collection: ${target.collection} ${detail}`,
    });
    return result;
  }
}
