import type { DuplicateAction, ImportResult, MissingSecret, PortableConnection } from '@shared/types/connection-transfer';
import { EventEmitter } from 'node:events';
import * as crypto from 'node:crypto';
import type {
  ConnectionProfile,
  ConnectionTestResult,
  ConnectionStatusEvent,
  DatabaseDialect,
  IDatabaseAdapter,
  OpenTransactions,
  ServerInfo,
} from '@shared/types/connection';
import { ProfileStore } from '../storage/profile-store';
import { SSHTunnelManager, SSHTunnelSession } from '../tunnel/ssh-tunnel-manager';
import { MySQLAdapter } from './adapters/mysql-adapter';
import { PostgresAdapter } from './adapters/postgres-adapter';
import { SQLiteAdapter } from './adapters/sqlite-adapter';
import { MongoAdapter } from './adapters/mongo-adapter';
import type { DedicatedAdapter } from './adapters/stream-utils';
import { guardReadOnly } from './read-only-guard';

export interface ActiveSession {
  id: string;
  profileId: string;
  profile: ConnectionProfile;
  adapter: IDatabaseAdapter;
  tunnel?: SSHTunnelSession;
  serverInfo: ServerInfo;
  databases: string[];
}

/**
 * The MySQL adapter seen from `database`: each statement on the shared connection runs right after
 * a `USE`, with no other tab's statement between them, and not at all if the `USE` fails. Connections of their own (stream, dedicated, UTC) open in `database` unless told otherwise.
 */
function mysqlInDatabase(adapter: IDatabaseAdapter, database: string): IDatabaseAdapter {
  const use = `USE \`${database.replace(/`/g, '``')}\``;
  const target = adapter as any;
  const inDatabase =
    (fn: (...args: any[]) => Promise<any>) =>
    async (...args: any[]) => {
      if (target.queryInDatabase) return target.queryInDatabase(database, ...args);
      await target.query(use);
      return fn.apply(target, args);
    };
  return new Proxy(target, {
    get(obj, prop) {
      const value = obj[prop];
      if (typeof value !== 'function') return value;
      if (prop === 'query' || prop === 'queryWithCancelToken') return inDatabase(value);
      if (prop === 'openDedicatedSession' || prop === 'openUtcSession') {
        return (db?: string, ...rest: any[]) => value.call(obj, db?.trim() ? db : database, ...rest);
      }
      if (prop === 'streamQuery') {
        return (sql: string, onBatch: any, options: any = {}) =>
          value.call(obj, sql, onBatch, { ...options, database: options.database?.trim() ? options.database : database });
      }
      return value.bind(obj);
    },
  }) as IDatabaseAdapter;
}

/** How long a server may take to say whether a transaction is open: Disconnect waits for it */
const TRANSACTION_ANSWER_MS = 2000;

interface DedicatedEntry {
  sessionId: string;
  database: string;
  adapter: Promise<DedicatedAdapter>;
  /** Set once open */
  opened?: DedicatedAdapter;
}

export interface ConnectionManagerOptions {
  profileStore?: ProfileStore;
  sshTunnelManager?: SSHTunnelManager;
  adapterFactory?: (dialect: DatabaseDialect) => IDatabaseAdapter;
}

export class ConnectionManager extends EventEmitter {
  private static instance: ConnectionManager | null = null;
  public readonly profileStore: ProfileStore;
  public readonly sshTunnelManager: SSHTunnelManager;
  private readonly adapterFactory: (dialect: DatabaseDialect) => IDatabaseAdapter;
  private sessions: Map<string, ActiveSession> = new Map();
  /** Dedicated connections, keyed by session + editor or job */
  private dedicated: Map<string, DedicatedEntry> = new Map();
  private disconnecting = new Set<string>();
  /** Editor connections replaced since their tab was last told */
  private reopened = new Set<string>();

  constructor(options: ConnectionManagerOptions = {}) {
    super();
    if (!ConnectionManager.instance) {
      ConnectionManager.instance = this;
    }
    this.profileStore = options.profileStore || new ProfileStore();
    this.sshTunnelManager = options.sshTunnelManager || new SSHTunnelManager();
    this.adapterFactory =
      options.adapterFactory ||
      ((dialect: DatabaseDialect) => {
        switch (dialect) {
          case 'mysql':
            return new MySQLAdapter();
          case 'postgres':
            return new PostgresAdapter();
          case 'sqlite':
            return new SQLiteAdapter();
          case 'mongodb':
            return new MongoAdapter();
          default:
            throw new Error(`Unsupported database dialect: ${dialect}`);
        }
      });
  }

  public static getInstance(options?: ConnectionManagerOptions): ConnectionManager {
    if (!ConnectionManager.instance) {
      ConnectionManager.instance = new ConnectionManager(options);
    }
    return ConnectionManager.instance;
  }

  public static resetInstance(): void {
    ConnectionManager.instance = null;
  }

  public validateProfile(profile: ConnectionProfile): { isValid: boolean; error?: string } {
    if (!profile.name || profile.name.trim() === '') {
      return {
        isValid: false,
        error: 'Connection Name cannot be empty',
      };
    }

    const validDialects: DatabaseDialect[] = ['mysql', 'postgres', 'sqlite', 'mongodb'];
    if (!validDialects.includes(profile.dialect)) {
      return {
        isValid: false,
        error: `Unsupported database dialect: ${profile.dialect}. Supported dialects: ${validDialects.join(', ')}`,
      };
    }

    if (profile.dialect === 'sqlite') {
      const rawPath = profile.filePath || profile.database;
      if (!rawPath || rawPath.trim() === '') {
        return {
          isValid: false,
          error: 'SQLite connection requires filePath or :memory:',
        };
      }
    } else {
      if (!profile.host || profile.host.trim() === '') {
        return {
          isValid: false,
          error: 'Host cannot be empty',
        };
      }

      if (profile.port !== undefined && (profile.port < 1 || profile.port > 65535)) {
        return {
          isValid: false,
          error: 'Port must be between 1 and 65535',
        };
      }

      if (profile.dialect === 'mongodb') {
        const isUri = profile.host.includes('://');
        if (isUri && !/^mongodb(\+srv)?:\/\//.test(profile.host)) {
          return {
            isValid: false,
            error: 'Invalid MongoDB connection scheme. Must start with mongodb:// or mongodb+srv://',
          };
        }
      }
    }

    return { isValid: true };
  }

  public emitStatus(event: ConnectionStatusEvent): void {
    this.emit('status-change', event);
  }

  public onStatusChange(callback: (event: ConnectionStatusEvent) => void): () => void {
    this.on('status-change', callback);
    return () => {
      this.off('status-change', callback);
    };
  }

  public async listProfiles(): Promise<ConnectionProfile[]> {
    return this.profileStore.listProfiles();
  }

  public async saveProfile(profile: ConnectionProfile, password?: string): Promise<string> {
    return this.profileStore.saveProfile(profile, password);
  }

  public async importProfiles(entries: PortableConnection[], onDuplicate: DuplicateAction): Promise<ImportResult> {
    return this.profileStore.importProfiles(entries, onDuplicate);
  }

  /** The secrets a connection needs and that were never entered: which ones, not their values */
  public async missingSecrets(profileId: string): Promise<MissingSecret[]> {
    const missing: MissingSecret[] = [];
    try {
      const profile = await this.profileStore.getProfile(profileId);
      if (!profile || profile.dialect === 'sqlite') return missing;
      // a saved blank password is one; undefined is none
      if (profile.username && (await this.profileStore.getPassword(profileId)) === undefined) missing.push('password');
      if (profile.ssh?.enabled && profile.ssh.authType === 'password' && !profile.ssh.password) missing.push('sshPassword');
    } catch {
      // a secret that cannot be decrypted: connect() says so
    }
    return missing;
  }

  public async deleteProfile(id: string): Promise<void> {
    // If any active session uses this profile, disconnect it first
    for (const [sessionId, session] of this.sessions.entries()) {
      if (session.profileId === id) {
        await this.disconnect(sessionId);
      }
    }
    await this.profileStore.deleteProfile(id);
  }

  public async testConnection(profile: ConnectionProfile, password?: string): Promise<ConnectionTestResult> {
    const validation = this.validateProfile(profile);
    if (!validation.isValid) {
      return {
        success: false,
        latencyMs: 0,
        error: validation.error,
      };
    }

    let tunnel: SSHTunnelSession | null = null;
    let adapter: IDatabaseAdapter | null = null;
    const startTime = performance.now();

    try {
      const effectiveProfile: ConnectionProfile = { ...profile };

      // 1. Ephemeral SSH Tunnel
      if (profile.ssh?.enabled) {
        tunnel = await this.sshTunnelManager.createEphemeralTunnel(profile.ssh, {
          targetHost: profile.host || '127.0.0.1',
          targetPort: profile.port || (profile.dialect === 'mysql' ? 3306 : profile.dialect === 'postgres' ? 5432 : 27017),
        });
        effectiveProfile.host = tunnel.localHost;
        effectiveProfile.port = tunnel.localPort;
      }

      // 2. Resolve password
      const resolvedPassword =
        password !== undefined && password !== ''
          ? password
          : profile.id
            ? await this.profileStore.getPassword(profile.id)
            : (password ?? profile.password);

      // 3. Create adapter and test
      adapter = this.adapterFactory(effectiveProfile.dialect);
      adapter.on('error', () => {});
      await adapter.connect(effectiveProfile, resolvedPassword);
      await adapter.ping();

      const latencyMs = Math.max(1, Math.round(performance.now() - startTime));
      const serverInfo = await adapter.getServerInfo();

      return {
        success: true,
        latencyMs,
        serverVersion: serverInfo.version
          ? `${this.getDialectDisplayName(profile.dialect)} ${serverInfo.version}`
          : this.getDialectDisplayName(profile.dialect),
        message: 'Connection successful',
      };
    } catch (err: any) {
      return {
        success: false,
        latencyMs: 0,
        error: err.message || 'Connection test failed',
      };
    } finally {
      // 4. Guaranteed teardown with zero socket leaks
      if (adapter) {
        try {
          await adapter.disconnect();
        } catch {}
      }
      if (tunnel) {
        try {
          await tunnel.stop();
        } catch {}
      }
    }
  }

  public async connect(
    profileId: string,
    password?: string
  ): Promise<{ sessionId: string; serverInfo: ServerInfo }> {
    const profile = await this.profileStore.getProfile(profileId);
    if (!profile) {
      throw new Error(`Profile not found for ID: ${profileId}`);
    }

    const validation = this.validateProfile(profile);
    if (!validation.isValid) {
      throw new Error(validation.error);
    }

    const sessionId = crypto.randomUUID();
    const effectiveProfile: ConnectionProfile = { ...profile };

    this.emitStatus({
      sessionId,
      profileId,
      status: 'CONNECTING',
      message: 'Connecting to database server...',
      timestamp: Date.now(),
    });

    let tunnel: SSHTunnelSession | undefined;
    let adapter: IDatabaseAdapter | undefined;

    try {
      // 1. Establish SSH tunnel if configured
      if (profile.ssh?.enabled) {
        const tunnelEndpoint = await this.sshTunnelManager.startTunnel(sessionId, {
          ...profile.ssh,
          targetHost: profile.host || '127.0.0.1',
          targetPort: profile.port || (profile.dialect === 'mysql' ? 3306 : profile.dialect === 'postgres' ? 5432 : 27017),
        });
        effectiveProfile.host = tunnelEndpoint.localHost;
        effectiveProfile.port = tunnelEndpoint.localPort;
        tunnel = this.sshTunnelManager.getTunnel(sessionId);
      }

      // 2. Resolve credentials
      const resolvedPassword =
        password !== undefined && password !== ''
          ? password
          : await this.profileStore.getPassword(profileId);

      // 3. Connect Adapter
      adapter = this.adapterFactory(effectiveProfile.dialect);

      adapter.on('error', (err: any) => {
        this.emitStatus({
          sessionId,
          profileId,
          status: 'ERROR',
          message: err.message || 'Connection error encountered',
          timestamp: Date.now(),
        });
      });

      await adapter.connect(effectiveProfile, resolvedPassword);
      await adapter.ping();

      const serverInfo = await adapter.getServerInfo();
      const databases = await adapter.listDatabases().catch(() => []);

      if (tunnel?.isActive === false) throw new Error('The SSH tunnel closed while connecting');

      const session: ActiveSession = {
        id: sessionId,
        profileId,
        profile,
        // every way to the server is taken from here, so this is where Read-Only mode is applied
        adapter: profile.readOnly === true ? guardReadOnly(adapter, profile.dialect) : adapter,
        tunnel,
        serverInfo,
        databases,
      };

      this.sessions.set(sessionId, session);

      tunnel?.once?.('down', (err: Error) => this.handleTunnelDown(sessionId, err));

      this.emitStatus({
        sessionId,
        profileId,
        status: 'CONNECTED',
        message: 'Connected successfully',
        timestamp: Date.now(),
      });

      return { sessionId, serverInfo };
    } catch (err: any) {
      this.emitStatus({
        sessionId,
        profileId,
        status: 'ERROR',
        message: err.message || 'Failed to connect',
        timestamp: Date.now(),
      });

      if (adapter) {
        try {
          await adapter.disconnect();
        } catch {}
      }
      if (tunnel) {
        try {
          await this.sshTunnelManager.stopTunnel(sessionId);
        } catch {}
      }
      throw err;
    }
  }

  private handleTunnelDown(sessionId: string, err: Error): void {
    const session = this.sessions.get(sessionId);
    if (!session || this.disconnecting.has(sessionId)) return;
    this.emit('tunnel-down', { sessionId, name: session.profile.name, message: err.message });
    void this.disconnect(sessionId);
  }

  public async disconnect(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    this.emitStatus({
      sessionId,
      profileId: session.profileId,
      status: 'DISCONNECTING',
      message: 'Disconnecting session...',
      timestamp: Date.now(),
    });

    // before the adapter and tunnel: closing may need both
    this.disconnecting.add(sessionId);
    await Promise.all(
      [...this.dedicated].filter(([, e]) => e.sessionId === sessionId).map(([key]) => this.closeDedicated(key))
    );

    try {
      await session.adapter.disconnect();
    } catch (err) {
      console.error(`[ConnectionManager] Error disconnecting adapter ${sessionId}:`, err);
    }

    if (session.tunnel) {
      try {
        await this.sshTunnelManager.stopTunnel(sessionId);
      } catch (err) {
        console.error(`[ConnectionManager] Error stopping tunnel ${sessionId}:`, err);
      }
    }

    this.sessions.delete(sessionId);
    this.disconnecting.delete(sessionId);

    this.emitStatus({
      sessionId,
      profileId: session.profileId,
      status: 'DISCONNECTED',
      message: 'Session disconnected',
      timestamp: Date.now(),
    });
  }

  public async listDatabases(sessionId: string): Promise<string[]> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Invalid session ID: ${sessionId}`);
    }

    try {
      const dbs = await session.adapter.listDatabases();
      session.databases = dbs;
      return dbs;
    } catch (err: any) {
      throw new Error(`Failed to list databases: ${err.message}`);
    }
  }

  public getSession(sessionId: string): ActiveSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * The session to use for `database`. On PostgreSQL a connection only sees the database it was
   * opened on, so another database gets a connection of its own (see PostgresAdapter.forDatabase).
   * MySQL reaches every database through one shared connection whose current database another tab
   * may have changed, so each statement runs right after a `USE` of `database` (see mysqlInDatabase).
   * A MongoDB database is a view of the one client (see MongoAdapter.forDatabase).
   */
  public getSessionFor(sessionId: string, database?: string): ActiveSession | undefined {
    const session = this.getSession(sessionId);
    if (session && database?.trim() && session.profile.dialect === 'mysql') {
      return { ...session, adapter: mysqlInDatabase(session.adapter, database.trim()), profile: { ...session.profile, database: database.trim() } };
    }
    if (!session || !database || !['postgres', 'mongodb'].includes(session.profile.dialect)) return session;
    const forDatabase = (session.adapter as any).forDatabase;
    if (typeof forDatabase !== 'function') return session;
    const adapter = forDatabase.call(session.adapter, database) as IDatabaseAdapter;
    if (adapter === session.adapter) return session;
    return { ...session, adapter, profile: { ...session.profile, database } };
  }

  /**
   * The connection of one SQL editor tab, opened on first use and kept until released, so its
   * transaction, temp tables and settings survive between runs. On MySQL the caller switches database
   * with `USE`; on PostgreSQL another database means a new connection (the old one is rolled back).
   * A lost connection is replaced here, never inside the handle. SQLite and MongoDB stay shared.
   * The returned adapter is a DedicatedAdapter: queries, streaming, cancel, close and `closed` only.
   * `reopened` says an earlier connection of this tab was replaced; it stays set for the next call
   * when `keepNotice` is given.
   */
  public async getEditorSession(
    sessionId: string,
    editorId: string,
    database?: string,
    keepNotice = false
  ): Promise<ActiveSession & { reopened: boolean }> {
    const key = `${sessionId}\neditor\n${editorId}`;
    const session = await this.openDedicatedEntry(sessionId, key, database);
    const reopened = this.reopened.has(key);
    if (!keepNotice) this.reopened.delete(key);
    return { ...session, reopened };
  }

  /**
   * The tab's connection only if it is already open (and, on PostgreSQL, on `database`). Never opens,
   * replaces or closes one.
   */
  public peekEditorSession(sessionId: string, editorId: string, database?: string): ActiveSession | undefined {
    const session = this.sessions.get(sessionId);
    const entry = this.dedicated.get(`${sessionId}\neditor\n${editorId}`);
    if (!session || !entry?.opened || entry.opened.closed) return undefined;
    const target = database?.trim() || session.profile.database || '';
    if (session.profile.dialect === 'postgres' && entry.database !== target) return undefined;
    return {
      ...session,
      adapter: entry.opened as unknown as IDatabaseAdapter,
      profile: { ...session.profile, database: target },
    };
  }

  public async releaseEditorSession(sessionId: string, editorId: string): Promise<void> {
    const key = `${sessionId}\neditor\n${editorId}`;
    this.reopened.delete(key);
    await this.closeDedicated(key);
  }

  /**
   * What disconnect() would roll back, asked of the server on connections already open. A connection
   * that is busy, fails or does not answer in time counts as having none.
   */
  public async openTransactions(sessionId: string): Promise<OpenTransactions> {
    const ask = async (connection: { hasOpenTransaction?: () => Promise<boolean> } | undefined): Promise<boolean> => {
      if (typeof connection?.hasOpenTransaction !== 'function') return false;
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          connection.hasOpenTransaction(),
          new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), TRANSACTION_ANSWER_MS))),
        ]);
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    };
    const prefix = `${sessionId}\neditor\n`;
    const editors = [...this.dedicated].filter(([key]) => key.startsWith(prefix));
    const [shared, ...open] = await Promise.all([
      ask(this.sessions.get(sessionId)?.adapter as { hasOpenTransaction?: () => Promise<boolean> } | undefined),
      ...editors.map(([, entry]) => ask(entry.opened)),
    ]);
    return { editorIds: editors.filter((_, i) => open[i]).map(([key]) => key.slice(prefix.length)), shared };
  }

  /** A connection of its own for a one-off job (import, restore, transfer); close() when done */
  public async openJobSession(
    sessionId: string,
    database?: string
  ): Promise<{ session: ActiveSession; close: () => Promise<void> }> {
    const key = `${sessionId}\njob\n${crypto.randomUUID()}`;
    const close = () => this.closeDedicated(key);
    try {
      return { session: await this.openDedicatedEntry(sessionId, key, database), close };
    } catch (err) {
      await close();
      throw err;
    }
  }

  /** Runs `fn` on a job connection, closed afterwards */
  public async withDedicatedSession<T>(
    sessionId: string,
    database: string | undefined,
    fn: (session: ActiveSession) => Promise<T>
  ): Promise<T> {
    const job = await this.openJobSession(sessionId, database);
    try {
      return await fn(job.session);
    } finally {
      await job.close();
    }
  }

  private async openDedicatedEntry(sessionId: string, key: string, database?: string): Promise<ActiveSession> {
    const session = this.sessions.get(sessionId);
    if (!session || this.disconnecting.has(sessionId)) {
      throw new Error(`Invalid session ID: ${sessionId}`);
    }
    const owner = session.adapter as { openDedicated?: (database?: string) => Promise<DedicatedAdapter> };
    if (typeof owner.openDedicated !== 'function') return this.getSessionFor(sessionId, database)!;

    const target = database?.trim() || session.profile.database || '';
    let entry = this.dedicated.get(key);
    const stale =
      entry &&
      (entry.opened?.closed ||
        (session.profile.dialect === 'postgres' && database?.trim() && entry.database !== target));
    if (!entry || stale) {
      const previous = entry;
      if (previous) this.reopened.add(key);
      const created: DedicatedEntry = { sessionId, database: target, adapter: owner.openDedicated(target) };
      this.dedicated.set(key, created);
      created.adapter.then(
        (adapter) => (created.opened = adapter),
        () => {
          if (this.dedicated.get(key) === created) this.dedicated.delete(key);
        }
      );
      entry = created;
      if (previous) await (await previous.adapter.catch(() => undefined))?.close();
    }

    return {
      ...session,
      adapter: (await entry.adapter) as unknown as IDatabaseAdapter,
      profile: { ...session.profile, database: database?.trim() || session.profile.database },
    };
  }

  private async closeDedicated(key: string): Promise<void> {
    const entry = this.dedicated.get(key);
    if (!entry) return;
    this.dedicated.delete(key);
    await (await entry.adapter.catch(() => undefined))?.close();
  }

  public getActiveSessions(): ActiveSession[] {
    return Array.from(this.sessions.values());
  }

  public async disconnectAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys());
    for (const id of ids) {
      try {
        await this.disconnect(id);
      } catch {}
    }
    this.sessions.clear();
    await this.sshTunnelManager.stopAll();
  }

  private getDialectDisplayName(dialect: DatabaseDialect): string {
    switch (dialect) {
      case 'mysql':
        return 'MySQL';
      case 'postgres':
        return 'PostgreSQL';
      case 'sqlite':
        return 'node:sqlite';
      case 'mongodb':
        return 'MongoDB';
      default:
        return dialect;
    }
  }
}
