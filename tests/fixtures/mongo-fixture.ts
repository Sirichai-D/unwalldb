// High-Fidelity MongoDB Fixture simulating mongodb MongoClient
import { EventEmitter } from 'node:events';

export interface MongoConnectionOptions {
  directConnection?: boolean;
  serverSelectionTimeoutMS?: number;
  connectTimeoutMS?: number;
  auth?: {
    username?: string;
    password?: string;
  };
  tls?: boolean;
  tlsCAFile?: string;
  tlsCertificateKeyFile?: string;
  tlsInsecure?: boolean;
  sshTunnelActive?: boolean; // metadata flag for SSH Guard check
}

export interface MongoCollectionOptions {
  capped?: boolean;
  size?: number;
  max?: number;
}

export interface MongoCollectionState {
  name: string;
  options?: MongoCollectionOptions;
  documents: any[];
}

export class MongoMockDb {
  public name: string;
  private fixture: MongoFixture;

  constructor(name: string, fixture: MongoFixture) {
    this.name = name;
    this.fixture = fixture;
  }

  public admin(): {
    ping: () => Promise<{ ok: number }>;
    listDatabases: () => Promise<{ databases: Array<{ name: string; sizeOnDisk: number; empty: boolean }> }>;
  } {
    return {
      ping: async () => {
        this.fixture._ensureConnected();
        return { ok: 1 };
      },
      listDatabases: async () => {
        this.fixture._ensureConnected();
        const dbs = Array.from(this.fixture.databases.keys()).map((name) => ({
          name,
          sizeOnDisk: 1048576,
          empty: false,
        }));
        return { databases: dbs };
      },
    };
  }

  public async createCollection(name: string, options?: MongoCollectionOptions): Promise<{ collectionName: string }> {
    this.fixture._ensureConnected();

    if (!name || name.trim() === '') {
      throw new Error('Collection name cannot be empty');
    }

    if (name.includes('$') || name.startsWith('system.')) {
      throw new Error(`Invalid collection name: '${name}'`);
    }

    let cols = this.fixture.databases.get(this.name);
    if (!cols) {
      cols = new Map();
      this.fixture.databases.set(this.name, cols);
    }

    if (cols.has(name)) {
      const err: any = new Error(`Collection ${this.name}.${name} already exists`);
      err.code = 48;
      err.codeName = 'NamespaceExists';
      throw err;
    }

    cols.set(name, {
      name,
      options,
      documents: [],
    });

    return { collectionName: name };
  }

  public async listCollections(): Promise<Array<{ name: string; type: string }>> {
    this.fixture._ensureConnected();
    const cols = this.fixture.databases.get(this.name);
    if (!cols) return [];

    return Array.from(cols.keys()).map((c) => ({
      name: c,
      type: 'collection',
    }));
  }

  public async dropDatabase(): Promise<boolean> {
    this.fixture._ensureConnected();
    if (!this.fixture.databases.has(this.name)) {
      return false;
    }
    const reserved = ['admin', 'config', 'local'];
    if (reserved.includes(this.name)) {
      const err: any = new Error(`Cannot drop reserved MongoDB database: '${this.name}'`);
      err.code = 13;
      err.codeName = 'Unauthorized';
      throw err;
    }

    this.fixture.databases.delete(this.name);
    return true;
  }
}

export class MongoFixture extends EventEmitter {
  public isConnected: boolean = false;
  public databases: Map<string, Map<string, MongoCollectionState>> = new Map();
  public lastUri?: string;
  public lastOptions?: MongoConnectionOptions;

  // Fault simulation
  private authError: boolean = false;
  private connectionError: boolean = false;

  constructor() {
    super();
    this.initDefaultDatabases();
  }

  private initDefaultDatabases(): void {
    const defaultDbs = ['admin', 'config', 'local', 'test'];
    for (const db of defaultDbs) {
      const cols = new Map<string, MongoCollectionState>();
      cols.set('system.version', { name: 'system.version', documents: [{ version: '7.0.5' }] });
      this.databases.set(db, cols);
    }
  }

  public simulateAuthError(enable: boolean = true): this {
    this.authError = enable;
    return this;
  }

  public simulateConnectionError(enable: boolean = true): this {
    this.connectionError = enable;
    return this;
  }

  public async connect(uri: string, options: MongoConnectionOptions = {}): Promise<void> {
    this.lastUri = uri;
    this.lastOptions = options;

    await new Promise((resolve) => setTimeout(resolve, 5));

    if (this.connectionError || uri.includes('unreachable.host')) {
      const err: any = new Error('Server selection timed out after 30000 ms');
      err.name = 'MongoServerSelectionError';
      err.reason = { type: 'ReplicaSetNoPrimary' };
      this.emit('error', err);
      throw err;
    }

    if (this.authError || uri.includes('invalid_user') || options.auth?.username === 'invalid_user') {
      const err: any = new Error('Authentication failed.');
      err.code = 18;
      err.codeName = 'AuthenticationFailed';
      this.emit('error', err);
      throw err;
    }

    // SSH Guard Verification:
    // When connecting through an SSH tunnel, directConnection MUST be true
    // to prevent driver topology discovery from redirecting to unreachable VPC internal IPs.
    if (options.sshTunnelActive || uri.includes('127.0.0.1') && options.sshTunnelActive) {
      if (options.directConnection !== true) {
        const err: any = new Error(
          'MongoDB SSH Guard Violation: "directConnection: true" must be enabled when connecting through an SSH tunnel.'
        );
        err.name = 'MongoSSHGuardError';
        throw err;
      }
    }

    this.isConnected = true;
  }

  public db(dbName: string = 'test'): MongoMockDb {
    this._ensureConnected();
    if (!this.databases.has(dbName)) {
      this.databases.set(dbName, new Map());
    }
    return new MongoMockDb(dbName, this);
  }

  public async close(_force?: boolean): Promise<void> {
    this.isConnected = false;
  }

  public _ensureConnected(): void {
    if (!this.isConnected) {
      throw new Error('MongoClient must be connected before performing operations');
    }
  }

  public teardown(): void {
    this.close();
    this.databases.clear();
    this.initDefaultDatabases();
    this.authError = false;
    this.connectionError = false;
  }
}

export function createMongoFixture(): MongoFixture {
  return new MongoFixture();
}
