// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Unit: Connection Adapters & Connection Manager', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = path.join(os.tmpdir(), `unwalldb-unit-adapter-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    fs.mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  describe('SQLiteAdapter (Node 24 native DatabaseSync)', () => {
    it('connects to in-memory database and executes queries', async () => {
      const adapter = new SQLiteAdapter();
      await adapter.connect({
        id: 'test-mem-sqlite',
        name: 'Memory SQLite',
        dialect: 'sqlite',
        filePath: ':memory:',
      });

      expect(adapter.getStatus()).toBe('CONNECTED');
      const pingOk = await adapter.ping();
      expect(pingOk).toBe(true);

      // Create table
      await adapter.query('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);');

      // Insert row
      const insertRes = await adapter.query("INSERT INTO users (name) VALUES ('Somchai');");
      expect(insertRes.affectedRows).toBe(1);
      expect(Number(insertRes.insertId)).toBe(1);

      // Select row
      const selectRes = await adapter.query<{ id: number; name: string }>('SELECT * FROM users;');
      expect(selectRes.rows.length).toBe(1);
      expect(selectRes.rows[0].name).toBe('Somchai');

      // Check database list
      const dbs = await adapter.listDatabases();
      expect(dbs).toContain('main');

      // Server info
      const serverInfo = await adapter.getServerInfo();
      expect(serverInfo.dialect).toBe('sqlite');
      expect(serverInfo.version).toContain('node:sqlite');

      await adapter.disconnect();
      expect(adapter.getStatus()).toBe('DISCONNECTED');
    });

    it('creates file-based SQLite database with its pragmas, in the default journal mode', async () => {
      const dbPath = path.join(tempDir, 'sample.db');
      const adapter = new SQLiteAdapter();
      await adapter.connect({
        id: 'file-sqlite',
        name: 'File SQLite',
        dialect: 'sqlite',
        filePath: dbPath,
      });

      expect(fs.existsSync(dbPath)).toBe(true);

      // The journal mode is left alone
      const pragmaRes = await adapter.query<{ journal_mode: string }>('PRAGMA journal_mode;');
      expect(pragmaRes.rows[0].journal_mode.toLowerCase()).toBe('delete');

      // Verify PRAGMA foreign_keys is 1 (ON)
      const fkRes = await adapter.query<{ foreign_keys: number }>('PRAGMA foreign_keys;');
      expect(fkRes.rows[0].foreign_keys).toBe(1);

      await adapter.disconnect();
    });

    it('rejects reserved Windows device names in SQLite filename', async () => {
      const adapter = new SQLiteAdapter();
      const reservedPath = path.join(tempDir, 'CON.db');

      await expect(
        adapter.connect({
          id: 'bad-file',
          name: 'Reserved',
          dialect: 'sqlite',
          filePath: reservedPath,
        })
      ).rejects.toThrow('Reserved Windows device filename not permitted');
    });

    it('rejects illegal filesystem characters in SQLite filename', async () => {
      const adapter = new SQLiteAdapter();
      const illegalPath = path.join(tempDir, 'bad<file>.db');

      await expect(
        adapter.connect({
          id: 'illegal-file',
          name: 'Illegal',
          dialect: 'sqlite',
          filePath: illegalPath,
        })
      ).rejects.toThrow('Invalid characters in SQLite filename');
    });
  });

  describe('ConnectionManager Profile Validation', () => {
    let connMgr: ConnectionManager;

    beforeEach(() => {
      connMgr = new ConnectionManager();
    });

    it('rejects unsupported database dialect', () => {
      const profile: ConnectionProfile = {
        id: 'p1',
        name: 'Redis',
        dialect: 'redis' as any,
        host: '127.0.0.1',
      };
      const val = connMgr.validateProfile(profile);
      expect(val.isValid).toBe(false);
      expect(val.error).toContain('Unsupported database dialect');
    });

    it('rejects empty host for MySQL, PostgreSQL, MongoDB', () => {
      const mysqlProf: ConnectionProfile = {
        id: 'p2',
        name: 'MySQL No Host',
        dialect: 'mysql',
        host: '   ',
      };
      expect(connMgr.validateProfile(mysqlProf).isValid).toBe(false);

      const pgProf: ConnectionProfile = {
        id: 'p3',
        name: 'PG No Host',
        dialect: 'postgres',
        host: '',
      };
      expect(connMgr.validateProfile(pgProf).isValid).toBe(false);

      const mongoProf: ConnectionProfile = {
        id: 'p4',
        name: 'Mongo No Host',
        dialect: 'mongodb',
        host: '',
      };
      expect(connMgr.validateProfile(mongoProf).isValid).toBe(false);
    });

    it('validates MongoDB URI scheme', () => {
      const badMongo: ConnectionProfile = {
        id: 'p5',
        name: 'HTTP Mongo',
        dialect: 'mongodb',
        host: 'http://localhost:27017',
      };
      expect(connMgr.validateProfile(badMongo).isValid).toBe(false);

      const goodMongo: ConnectionProfile = {
        id: 'p6',
        name: 'Good Mongo',
        dialect: 'mongodb',
        host: 'mongodb://localhost:27017',
      };
      expect(connMgr.validateProfile(goodMongo).isValid).toBe(true);
    });

    it('requires filePath or :memory: for SQLite', () => {
      const badSqlite: ConnectionProfile = {
        id: 'p7',
        name: 'Empty SQLite',
        dialect: 'sqlite',
        filePath: '',
        database: '',
      };
      expect(connMgr.validateProfile(badSqlite).isValid).toBe(false);

      const goodSqlite: ConnectionProfile = {
        id: 'p8',
        name: 'Memory SQLite',
        dialect: 'sqlite',
        filePath: ':memory:',
      };
      expect(connMgr.validateProfile(goodSqlite).isValid).toBe(true);
    });
  });

  describe('ConnectionManager Ephemeral Probe on SQLite', () => {
    it('executes ephemeral testConnection without creating session', async () => {
      const connMgr = new ConnectionManager();
      const profile: ConnectionProfile = {
        id: 'probe-test',
        name: 'Ephemeral Probe',
        dialect: 'sqlite',
        filePath: ':memory:',
      };

      const result = await connMgr.testConnection(profile);
      expect(result.success).toBe(true);
      expect(result.latencyMs).toBeGreaterThanOrEqual(1);
      expect(result.serverVersion).toContain('node:sqlite');
      expect(connMgr.getActiveSessions().length).toBe(0);
    });
  });
});
