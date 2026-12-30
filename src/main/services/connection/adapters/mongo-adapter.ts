import { BSON, MongoClient, MongoClientOptions } from 'mongodb';
import { BaseAdapter } from './base-adapter';
import { RowBatcher, throwIfAborted } from './stream-utils';
import { verifyMongoSSHGuard } from '../../tunnel/ssh-tunnel-manager';
import { readOnlyError } from '../read-only-guard';
import type {
  ConnectionProfile,
  DatabaseDialect,
  QueryResult,
  ServerInfo,
  StreamBatchHandler,
  StreamQueryOptions,
} from '@shared/types/connection';

const CURSOR_VERBS = ['find', 'aggregate', 'listCollections', 'listIndexes'];
const AUTHENTICATION_FAILED = 18;

/** A copy of a BSON value made of what survives IPC: class instances would arrive as empty objects */
function toPlain(value: any): any {
  if (typeof value === 'bigint') return String(value);
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  if (value instanceof RegExp) return String(value);
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map(toPlain);
  switch (value._bsontype) {
    case 'ObjectId':
      return value.toHexString();
    case 'Binary':
      if (value.sub_type === 4 && value.position === 16) return value.toUUID().toString();
      return new Uint8Array(value.buffer.subarray(0, value.position));
    case 'Decimal128':
    case 'Long':
    case 'Timestamp':
      return value.toString();
    case 'Code':
      return value.code;
    case 'MinKey':
    case 'MaxKey':
      return value._bsontype;
    case 'DBRef':
      return toPlain({ $ref: value.collection, $id: value.oid, $db: value.db });
    default:
      return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, toPlain(inner)]));
  }
}

export class MongoAdapter extends BaseAdapter {
  public readonly dialect: DatabaseDialect = 'mongodb';
  private client: MongoClient | null = null;
  private serverVersionString: string = '7.0.0';
  /** Cursors being read by queryDocuments, so Stop and the query timeout can end them. */
  private readonly openReads = new Map<string, () => void>();

  public async connect(profile: ConnectionProfile, password?: string): Promise<void> {
    if (!profile.host || profile.host.trim() === '') {
      throw new Error('Host cannot be empty');
    }

    this.setStatus('CONNECTING');
    this.currentProfile = profile;

    const resolvedPassword = password ?? profile.password;
    const isSshActive = Boolean(profile.ssh?.enabled);

    // Enforce MongoDB SSH Guard
    const directConn = isSshActive ? true : false;
    verifyMongoSSHGuard({ sshTunnelActive: isSshActive, directConnection: directConn });

    let connectionUri = profile.host;
    const isDirectUri = connectionUri.startsWith('mongodb://') || connectionUri.startsWith('mongodb+srv://');

    if (!isDirectUri) {
      const port = profile.port || 27017;
      const db = profile.database && profile.database.trim() !== '' ? profile.database : 'test';
      connectionUri = `mongodb://${profile.host}:${port}/${db}`;
    }

    const clientOptions: MongoClientOptions = {
      serverSelectionTimeoutMS: profile.connectionTimeoutMs || 5000,
      connectTimeoutMS: profile.connectionTimeoutMs || 5000,
      directConnection: directConn,
    };

    if (profile.username) {
      clientOptions.auth = {
        username: profile.username,
        password: resolvedPassword,
      };
    }

    if (profile.ssl?.enabled) {
      clientOptions.tls = true;
      if (profile.ssl.caFile) clientOptions.tlsCAFile = profile.ssl.caFile;
      if (profile.ssl.certFile) clientOptions.tlsCertificateKeyFile = profile.ssl.certFile;
      if (profile.ssl.rejectUnauthorized !== undefined) {
        clientOptions.tlsInsecure = !profile.ssl.rejectUnauthorized;
      }
    }

    try {
      await this.openClient(connectionUri, clientOptions, isDirectUri);

      await this.discoverMetadata();
      this.setStatus('CONNECTED');

      if (profile.keepaliveIntervalSec && profile.keepaliveIntervalSec > 0) {
        this.startKeepalive(profile.keepaliveIntervalSec);
      }
    } catch (err: any) {
      this.setStatus('ERROR', err.message);
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      if (this.client) {
        try {
          await this.client.close();
        } catch {}
        this.client = null;
      }
      throw err;
    }
  }

  /**
   * With host and port the driver authenticates against the database in the URI. A user made there
   * keeps working; one made in `admin` (such as root) is tried next. A URI says for itself.
   */
  private async openClient(uri: string, options: MongoClientOptions, isDirectUri: boolean): Promise<void> {
    try {
      this.client = new MongoClient(uri, options);
      await this.client.connect();
    } catch (err: any) {
      if (isDirectUri || !options.auth || err?.code !== AUTHENTICATION_FAILED) throw err;
      await this.client?.close().catch(() => {});
      this.client = new MongoClient(uri, { ...options, authSource: 'admin' });
      try {
        await this.client.connect();
      } catch {
        throw err;
      }
      console.info('[MongoAdapter] Authentication against the connection database failed; connected with authSource=admin');
    }
  }

  private async discoverMetadata(): Promise<void> {
    if (!this.client) return;

    try {
      const adminDb = this.client.db('admin');
      const buildInfo = await adminDb.command({ buildInfo: 1 });
      if (buildInfo?.version) {
        this.serverVersionString = buildInfo.version;
      }
    } catch {
      this.serverVersionString = '7.0.0';
    }
  }

  /**
   * This adapter with `database` as the one commands run in. It shares the client and the open cursors,
   * and cannot close them.
   */
  public forDatabase(database?: string): MongoAdapter {
    const name = database?.trim();
    if (!name || name === this.currentProfile?.database) return this;
    const view: MongoAdapter = Object.create(this);
    view.currentProfile = { ...this.currentProfile!, database: name };
    view.disconnect = async () => {};
    return view;
  }

  public async disconnect(): Promise<void> {
    this.stopKeepalive();
    if (this.client) {
      this.setStatus('DISCONNECTING');
      try {
        await this.client.close();
      } catch {
        // Safe close
      }
      this.client = null;
    }
    this.setStatus('DISCONNECTED');
  }

  public async ping(): Promise<boolean> {
    if (!this.client) {
      throw new Error('MongoDB client is not connected');
    }
    try {
      await this.client.db('admin').command({ ping: 1 });
      return true;
    } catch (err: any) {
      this.setStatus('ERROR', err.message);
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      throw err;
    }
  }

  public async query<T = any>(commandJson: string): Promise<QueryResult<T>> {
    if (!this.client) {
      throw new Error('MongoDB client is not connected');
    }

    const startTime = performance.now();
    const command = JSON.parse(commandJson);
    const dbName = this.currentProfile?.database || 'admin';
    const result = await this.client.db(dbName).command(command);
    const executionTimeMs = Math.round(performance.now() - startTime);

    return {
      rows: Array.isArray(result) ? (result as T[]) : [result as T],
      executionTimeMs,
    };
  }

  /**
   * Like query(), but a cursor command is read past its first batch: up to `limit` + 1 documents
   * (the extra one tells the caller more exist), or all of them when `limit` is 0.
   */
  public async queryDocuments<T = any>(
    commandJson: string,
    limit: number,
    queryId: string
  ): Promise<QueryResult<T>> {
    if (!this.client) {
      throw new Error('MongoDB client is not connected');
    }
    const command = JSON.parse(commandJson);
    // An explained aggregate answers with a plain document, not a cursor
    if (!CURSOR_VERBS.includes(Object.keys(command)[0]) || command.explain) {
      return this.query<T>(commandJson);
    }
    if (command.aggregate !== undefined && !command.cursor) command.cursor = {};

    const startTime = performance.now();
    const cursor = this.client.db(this.currentProfile?.database || 'admin').runCursorCommand(command);
    const wanted = limit > 0 ? limit + 1 : Infinity;
    cursor.setBatchSize(Math.min(wanted, 1000));
    const docs: any[] = [];
    let cancelled = false;
    this.openReads.set(queryId, () => {
      cancelled = true;
      cursor.close().catch(() => {});
    });
    try {
      for await (const doc of cursor) {
        docs.push(doc);
        if (cancelled || docs.length >= wanted) break;
      }
      // A closed cursor can just stop iterating: never pass a partial read off as complete
      if (cancelled) throw new Error('Query cancelled');
    } finally {
      this.openReads.delete(queryId);
      await cursor.close().catch(() => {});
    }

    return {
      // The shape a command reply has, which QueryExecutor already unpacks
      rows: [{ cursor: { id: 0, firstBatch: docs } } as T],
      executionTimeMs: Math.round(performance.now() - startTime),
    };
  }

  /** One page of a collection for the table grid, and how many documents it has in all */
  public async readPage(
    collection: string,
    sort: Map<string, 1 | -1>,
    skip: number,
    limit: number,
    skipCount = false
  ): Promise<{ documents: Record<string, any>[]; total: number }> {
    if (!this.client) {
      throw new Error('MongoDB client is not connected');
    }
    const target = this.client.db(this.currentProfile?.database || 'admin').collection(collection);
    // useBigInt64: an int64 past 2^53 would otherwise be rounded
    const [found, total] = await Promise.all([
      target.find({}, { sort, skip, limit, useBigInt64: true, allowDiskUse: true }).toArray(),
      skipCount ? 0 : target.countDocuments(),
    ]);
    const documents = found.map((doc) => {
      const plain = toPlain(doc);
      // rows are keyed by String(_id), which would be the same for every compound _id
      if (plain._id instanceof Date) plain._id = plain._id.toISOString();
      else if (plain._id instanceof Uint8Array) plain._id = Buffer.from(plain._id).toString('hex');
      else if (plain._id && typeof plain._id === 'object') plain._id = JSON.stringify(plain._id);
      return plain;
    });
    return { documents, total };
  }

  /** A collection of the selected database, for the document view */
  public collection(name: string, forWriting = false) {
    if (!this.client) {
      throw new Error('MongoDB client is not connected');
    }
    // the read-only wrapper only checks the methods that take a statement
    if (forWriting && this.currentProfile?.readOnly) throw readOnlyError();
    return this.client.db(this.currentProfile?.database || 'admin').collection(name);
  }

  /**
   * Inserts Extended JSON documents, as a backup holds them, or plain JSON when `ejson` is false. insertMany() splits
   * the documents into commands the server accepts.
   */
  public async importDocuments(
    collection: string,
    documents: any[],
    ejson: boolean
  ): Promise<{ inserted: number; error?: string }> {
    if (!this.client) {
      throw new Error('MongoDB client is not connected');
    }
    // the read-only wrapper only checks the methods that take a statement
    if (this.currentProfile?.readOnly) throw readOnlyError();
    if (documents.length === 0) return { inserted: 0 };
    const db = this.client.db(this.currentProfile?.database || 'admin');
    try {
      const reply = await db
        .collection(collection)
        .insertMany(ejson ? documents.map((doc) => BSON.EJSON.deserialize(doc, { relaxed: false })) : documents);
      return { inserted: reply.insertedCount };
    } catch (err: any) {
      // some documents refused: say how many got in
      if (typeof err?.result?.insertedCount !== 'number') throw err;
      return { inserted: err.result.insertedCount, error: err.message };
    }
  }

  public async cancelQuery(queryId: string): Promise<boolean> {
    const stop = this.openReads.get(queryId);
    stop?.();
    return Boolean(stop);
  }

  public async streamQuery(
    commandJson: string,
    onBatch: StreamBatchHandler,
    options: StreamQueryOptions = {}
  ): Promise<void> {
    if (!this.client) {
      throw new Error('MongoDB client is not connected');
    }
    const { signal } = options;
    throwIfAborted(signal);
    const command = JSON.parse(commandJson);
    const db = this.client.db(this.currentProfile?.database || 'admin');
    const batcher = new RowBatcher(onBatch, options.batchSize, signal);
    const verb = Object.keys(command)[0];

    if (CURSOR_VERBS.includes(verb)) {
      if (verb === 'aggregate' && !command.cursor) command.cursor = {};
      const cursor = db.runCursorCommand(command);
      cursor.setBatchSize(options.batchSize || 1000);
      const onAbort = () => {
        cursor.close().catch(() => {});
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        for await (const doc of cursor) await batcher.push(doc);
        throwIfAborted(signal);
      } finally {
        signal?.removeEventListener('abort', onAbort);
        await cursor.close().catch(() => {});
      }
    } else {
      await batcher.push(await db.command(command));
    }
    await batcher.finish();
  }

  public async listDatabases(): Promise<string[]> {
    if (!this.client) {
      throw new Error('MongoDB client is not connected');
    }
    const adminDb = this.client.db('admin');
    const result = await adminDb.command({ listDatabases: 1 });
    if (!result?.databases || !Array.isArray(result.databases)) {
      return [];
    }
    return result.databases.map((d: any) => d.name);
  }

  public async getServerInfo(): Promise<ServerInfo> {
    return {
      version: this.serverVersionString,
      dialect: this.dialect,
      currentDatabase: this.currentProfile?.database || 'admin',
    };
  }
}
