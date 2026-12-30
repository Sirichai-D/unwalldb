// @vitest-environment node
/**
 * Milestone 2 Challenger Empirical Verification Suite
 * Adversarial tests directly verifying:
 * 1. 5-state lifecycle progression (DISCONNECTED -> CONNECTING -> CONNECTED -> DISCONNECTING -> DISCONNECTED & ERROR)
 * 2. Ephemeral testConnection probe: guaranteed zero session and socket leaks, immediate file unlinking
 * 3. Heartbeat keepalive ping loop: abrupt socket drop triggers ERROR, stops timers cleanly
 * 4. ProfileStore encryption: DPAPI / AES-256-GCM fallback preserves Thai Unicode passwords, no plaintext in profiles.json
 * 5. Node 24 native node:sqlite DatabaseSync: WAL pragmas, busy_timeout 5000ms, clean disconnect with zero EBUSY file locks
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { ProfileStore } from '../../src/main/services/storage/profile-store';
import { SQLiteAdapter } from '../../src/main/services/connection/adapters/sqlite-adapter';
import { BaseAdapter } from '../../src/main/services/connection/adapters/base-adapter';
import type {
  ConnectionProfile,
  ConnectionStatusEvent,
  DatabaseDialect,
  QueryResult,
  ServerInfo,
} from '../../src/shared/types/connection';

describe('Milestone 2 Challenger Empirical Verification Suite', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = path.join(
      os.tmpdir(),
      `unwalldb-m2-challenger-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    fs.mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. Five-State Lifecycle Progression & Event Sequence Verification
  // =========================================================================
  describe('Dimension 1: 5-State Lifecycle Progression & Event Sequencing', () => {
    it('accurately traces DISCONNECTED -> CONNECTING -> CONNECTED -> DISCONNECTING -> DISCONNECTED on normal lifecycle', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const connMgr = new ConnectionManager({ profileStore: store });

      const profile: ConnectionProfile = {
        id: 'sqlite-lifecycle-p1',
        name: 'SQLite Lifecycle Test',
        dialect: 'sqlite',
        filePath: ':memory:',
      };
      await connMgr.saveProfile(profile);

      const events: ConnectionStatusEvent[] = [];
      const unsub = connMgr.onStatusChange((e) => events.push(e));

      // 1. Connect
      const { sessionId, serverInfo } = await connMgr.connect('sqlite-lifecycle-p1');
      expect(sessionId).toBeDefined();
      expect(serverInfo.dialect).toBe('sqlite');
      expect(connMgr.getActiveSessions().length).toBe(1);

      // 2. Disconnect
      await connMgr.disconnect(sessionId);
      expect(connMgr.getActiveSessions().length).toBe(0);

      // Verify event order and statuses
      expect(events.length).toBe(4);
      expect(events[0].status).toBe('CONNECTING');
      expect(events[0].sessionId).toBe(sessionId);
      expect(events[1].status).toBe('CONNECTED');
      expect(events[1].sessionId).toBe(sessionId);
      expect(events[2].status).toBe('DISCONNECTING');
      expect(events[2].sessionId).toBe(sessionId);
      expect(events[3].status).toBe('DISCONNECTED');
      expect(events[3].sessionId).toBe(sessionId);

      unsub();
    });

    it('emits CONNECTING -> ERROR and leaves no active session when connection fails', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const connMgr = new ConnectionManager({ profileStore: store });

      // Bad sqlite file path (Windows reserved name)
      const badProfile: ConnectionProfile = {
        id: 'bad-sqlite-con',
        name: 'Reserved Name DB',
        dialect: 'sqlite',
        filePath: path.join(tempDir, 'CON.db'),
      };
      await connMgr.saveProfile(badProfile);

      const events: ConnectionStatusEvent[] = [];
      connMgr.onStatusChange((e) => events.push(e));

      await expect(connMgr.connect('bad-sqlite-con')).rejects.toThrow();

      expect(connMgr.getActiveSessions().length).toBe(0);
      expect(events.length).toBe(2);
      expect(events[0].status).toBe('CONNECTING');
      expect(events[1].status).toBe('ERROR');
      expect(events[1].message).toContain('Reserved Windows device filename not permitted');
    });

    it('handles multiple concurrent connects and disconnects without state cross-talk', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const connMgr = new ConnectionManager({ profileStore: store });

      const p1: ConnectionProfile = { id: 'prof-1', name: 'DB 1', dialect: 'sqlite', filePath: ':memory:' };
      const p2: ConnectionProfile = { id: 'prof-2', name: 'DB 2', dialect: 'sqlite', filePath: ':memory:' };
      const p3: ConnectionProfile = { id: 'prof-3', name: 'DB 3', dialect: 'sqlite', filePath: ':memory:' };

      await store.saveProfile(p1);
      await store.saveProfile(p2);
      await store.saveProfile(p3);

      const [s1, s2, s3] = await Promise.all([
        connMgr.connect('prof-1'),
        connMgr.connect('prof-2'),
        connMgr.connect('prof-3'),
      ]);

      expect(connMgr.getActiveSessions().length).toBe(3);

      // Disconnect s2
      await connMgr.disconnect(s2.sessionId);
      expect(connMgr.getActiveSessions().length).toBe(2);
      expect(connMgr.getSession(s2.sessionId)).toBeUndefined();
      expect(connMgr.getSession(s1.sessionId)).toBeDefined();
      expect(connMgr.getSession(s3.sessionId)).toBeDefined();

      // Disconnect all
      await connMgr.disconnectAll();
      expect(connMgr.getActiveSessions().length).toBe(0);
    });
  });

  // =========================================================================
  // 2. Ephemeral Probe Leak Verification & Teardown Guarantee
  // =========================================================================
  describe('Dimension 2: Ephemeral testConnection Probe Leak Elimination', () => {
    it('guarantees zero sessions registered during successful and failing probes', async () => {
      const connMgr = new ConnectionManager();

      // 10 rapid alternating valid and invalid probes
      for (let i = 0; i < 10; i++) {
        if (i % 2 === 0) {
          const res = await connMgr.testConnection({
            id: `probe-${i}`,
            name: `Probe ${i}`,
            dialect: 'sqlite',
            filePath: ':memory:',
          });
          expect(res.success).toBe(true);
        } else {
          const res = await connMgr.testConnection({
            id: `probe-${i}`,
            name: `Probe ${i}`,
            dialect: 'sqlite',
            filePath: '', // Invalid
          });
          expect(res.success).toBe(false);
        }
      }

      // Assert zero session leak
      expect(connMgr.getActiveSessions().length).toBe(0);
    });

    it('probes a live disk file and completely releases file handle immediately in finally block', async () => {
      const connMgr = new ConnectionManager();
      const diskDbPath = path.join(tempDir, 'probe-lock-test.db');

      // Create an empty DB first or let probe create it
      const probeRes = await connMgr.testConnection({
        id: 'probe-disk-test',
        name: 'Probe Disk DB',
        dialect: 'sqlite',
        filePath: diskDbPath,
      });
      expect(probeRes.success).toBe(true);
      expect(fs.existsSync(diskDbPath)).toBe(true);

      // If the probe leaked the file handle on Windows, fs.unlinkSync will throw EPERM or EBUSY
      expect(() => {
        fs.unlinkSync(diskDbPath);
        // Also cleanup wal/shm if present
        if (fs.existsSync(diskDbPath + '-wal')) fs.unlinkSync(diskDbPath + '-wal');
        if (fs.existsSync(diskDbPath + '-shm')) fs.unlinkSync(diskDbPath + '-shm');
      }).not.toThrow();

      expect(fs.existsSync(diskDbPath)).toBe(false);
    });
  });

  // =========================================================================
  // 3. Heartbeat Keepalive Ping Loop & Socket Drop Resilience
  // =========================================================================
  describe('Dimension 3: Heartbeat Keepalive Ping Loop & Abrupt Failure Handling', () => {
    // Concrete test adapter implementing BaseAdapter to isolate keepalive logic
    class MockFailingAdapter extends BaseAdapter {
      public readonly dialect: DatabaseDialect = 'sqlite';
      public pingCalls: number = 0;
      public shouldFailPing: boolean = false;

      public async connect(): Promise<void> {
        this.setStatus('CONNECTED');
      }
      public async disconnect(): Promise<void> {
        this.stopKeepalive();
        this.setStatus('DISCONNECTED');
      }
      public async ping(): Promise<boolean> {
        this.pingCalls++;
        if (this.shouldFailPing) {
          throw new Error('Socket closed abruptly (ECONNRESET)');
        }
        return true;
      }
      public async query(): Promise<QueryResult<any>> {
        return { rows: [], executionTimeMs: 0 };
      }
      public async listDatabases(): Promise<string[]> {
        return ['mock'];
      }
      public async getServerInfo(): Promise<ServerInfo> {
        return { version: '1.0.0', dialect: 'sqlite' };
      }
    }

    it('keeps running when pings succeed and stops cleanly on manual disconnect', async () => {
      vi.useFakeTimers();
      const adapter = new MockFailingAdapter();
      await adapter.connect();

      adapter.startKeepalive(5); // 5 sec interval

      // Advance 10 seconds -> 2 pings
      await vi.advanceTimersByTimeAsync(11000);
      expect(adapter.pingCalls).toBe(2);
      expect(adapter.getStatus()).toBe('CONNECTED');

      // Manual disconnect stops timer
      await adapter.disconnect();
      expect(adapter.getStatus()).toBe('DISCONNECTED');

      // Advance more time -> no more pings
      await vi.advanceTimersByTimeAsync(10000);
      expect(adapter.pingCalls).toBe(2);

      vi.useRealTimers();
    });

    it('triggers ERROR status and clears keepalive timer upon abrupt socket failure', async () => {
      vi.useFakeTimers();
      const adapter = new MockFailingAdapter();
      await adapter.connect();

      let emittedError: any = null;
      adapter.on('error', (err) => {
        emittedError = err;
      });

      adapter.startKeepalive(2); // 2 sec interval

      // First tick succeeds
      await vi.advanceTimersByTimeAsync(2100);
      expect(adapter.pingCalls).toBe(1);
      expect(adapter.getStatus()).toBe('CONNECTED');

      // Now trigger socket drop before next tick
      adapter.shouldFailPing = true;

      // Next tick triggers error
      await vi.advanceTimersByTimeAsync(2100);
      expect(adapter.pingCalls).toBe(2);
      expect(adapter.getStatus()).toBe('ERROR');
      expect(emittedError).toBeDefined();
      expect(emittedError.message).toContain('Socket closed abruptly');

      // Verify timer is dead (no more ping calls even if time advances)
      await vi.advanceTimersByTimeAsync(10000);
      expect(adapter.pingCalls).toBe(2);

      vi.useRealTimers();
    });

    it('propagates adapter keepalive ERROR to ConnectionManager status events', async () => {
      vi.useFakeTimers();
      const testAdapter = new MockFailingAdapter();
      const store = new ProfileStore({ storageDir: tempDir });
      const connMgr = new ConnectionManager({
        profileStore: store,
        adapterFactory: () => testAdapter,
      });

      const profile: ConnectionProfile = {
        id: 'keepalive-test-prof',
        name: 'Keepalive Test',
        dialect: 'sqlite',
        filePath: ':memory:',
      };
      await store.saveProfile(profile);

      const statusEvents: ConnectionStatusEvent[] = [];
      connMgr.onStatusChange((e) => statusEvents.push(e));

      const { sessionId } = await connMgr.connect('keepalive-test-prof');
      expect(testAdapter.getStatus()).toBe('CONNECTED');

      testAdapter.startKeepalive(3);

      // Now simulate network drop
      testAdapter.shouldFailPing = true;
      await vi.advanceTimersByTimeAsync(3500);

      // Verify ConnectionManager emitted status-change ERROR
      const errorEvent = statusEvents.find((e) => e.status === 'ERROR');
      expect(errorEvent).toBeDefined();
      expect(errorEvent?.sessionId).toBe(sessionId);
      expect(errorEvent?.message).toContain('Socket closed abruptly');

      await connMgr.disconnect(sessionId);
      vi.useRealTimers();
    });
  });

  // =========================================================================
  // 4. ProfileStore Security, Thai Unicode, & Disk Invariants
  // =========================================================================
  describe('Dimension 4: ProfileStore Encryption & Thai Unicode Fidelity', () => {
    it('preserves Thai Unicode password (รหัสผ่าน_unwalldb_ทดสอบ#555!@$) and raw password is NEVER in profiles.json', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const thaiSecret = 'รหัสผ่าน_unwalldb_ทดสอบ#555!@$';

      const profile: ConnectionProfile = {
        id: 'thai-secure-profile',
        name: 'ฐานข้อมูลทดสอบ (Test DB)',
        dialect: 'postgres',
        host: '127.0.0.1',
        port: 5432,
        username: 'สมชาย',
        savePassword: true,
      };

      await store.saveProfile(profile, thaiSecret);

      // 1. Password must be completely absent from profiles.json
      const profilesJsonPath = path.join(tempDir, 'profiles.json');
      expect(fs.existsSync(profilesJsonPath)).toBe(true);
      const profilesRaw = fs.readFileSync(profilesJsonPath, 'utf8');
      expect(profilesRaw).not.toContain(thaiSecret);
      expect(profilesRaw).not.toContain('รหัสผ่าน');

      // 2. Parsed profile object from store must not contain password key
      const loaded = await store.getProfile('thai-secure-profile');
      expect((loaded as any).password).toBeUndefined();
      expect(loaded?.name).toBe('ฐานข้อมูลทดสอบ (Test DB)');
      expect(loaded?.username).toBe('สมชาย');

      // 3. Vault file exists and is encrypted (AES-256-GCM or DPAPI)
      const vaultPath = path.join(tempDir, 'vault.enc');
      expect(fs.existsSync(vaultPath)).toBe(true);
      const vaultRaw = fs.readFileSync(vaultPath, 'utf8');
      expect(vaultRaw).not.toContain(thaiSecret); // Not plaintext in vault either
      expect(vaultRaw).toMatch(/dpapi:|aes-gcm:/);

      // 4. getPassword reconstructs exact UTF-8 byte string
      const retrieved = await store.getPassword('thai-secure-profile');
      expect(retrieved).toBe(thaiSecret);
      expect(Buffer.from(retrieved!, 'utf8').equals(Buffer.from(thaiSecret, 'utf8'))).toBe(true);
    });

    it('safely handles corrupted vault ciphertext without throwing unhandled exceptions', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const profile: ConnectionProfile = {
        id: 'tamper-test',
        name: 'Tamper DB',
        dialect: 'mysql',
        host: 'localhost',
        savePassword: true,
      };

      await store.saveProfile(profile, 'OriginalSecret123');

      // Corrupt the vault.enc content
      const vaultPath = path.join(tempDir, 'vault.enc');
      fs.writeFileSync(vaultPath, JSON.stringify({ 'tamper-test': 'aes-gcm:corruptedbase64payloadhere==' }));

      // Reload store with corrupted vault
      const newStore = new ProfileStore({ storageDir: tempDir });
      await expect(newStore.getPassword('tamper-test')).rejects.toThrow("can't be decrypted");
    });

    it('strictly isolates in-memory transient passwords from disk persistence', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const inMemProfile: ConnectionProfile = {
        id: 'transient-prof',
        name: 'Transient Password Test',
        dialect: 'sqlite',
        filePath: ':memory:',
        savePassword: false,
      };

      await store.saveProfile(inMemProfile, 'VolatilePassword999');

      // Available while process is active
      expect(await store.getPassword('transient-prof')).toBe('VolatilePassword999');

      // Verify vault.enc does NOT contain transient profile id
      const vaultPath = path.join(tempDir, 'vault.enc');
      if (fs.existsSync(vaultPath)) {
        const vaultContent = fs.readFileSync(vaultPath, 'utf8');
        expect(vaultContent).not.toContain('transient-prof');
        expect(vaultContent).not.toContain('VolatilePassword999');
      }

      // Simulate app restart by instantiating new ProfileStore on same directory
      const restartedStore = new ProfileStore({ storageDir: tempDir });
      expect(await restartedStore.getPassword('transient-prof')).toBeUndefined();
    });
  });

  // =========================================================================
  // 5. Node 24 native node:sqlite DatabaseSync, WAL Pragmas, & EBUSY Lock Checks
  // =========================================================================
  describe('Dimension 5: Node 24 native node:sqlite DatabaseSync, WAL, & EBUSY Locks', () => {
    it('verifies all default pragmas on real disk file (default journal mode, page_size 4096, busy_timeout 5000, foreign_keys ON)', async () => {
      const dbPath = path.join(tempDir, 'pragmas-test.db');
      const adapter = new SQLiteAdapter();

      await adapter.connect({
        id: 'p-pragmas',
        name: 'Pragmas Test',
        dialect: 'sqlite',
        filePath: dbPath,
      });

      // 1. journal_mode is left alone
      const jmRes = await adapter.query<{ journal_mode: string }>('PRAGMA journal_mode;');
      expect(jmRes.rows[0].journal_mode.toLowerCase()).toBe('delete');

      // 2. page_size == 4096
      const psRes = await adapter.query<{ page_size: number }>('PRAGMA page_size;');
      expect(psRes.rows[0].page_size).toBe(4096);

      // 3. busy_timeout == 5000
      const btRes = await adapter.query<{ timeout: number }>('PRAGMA busy_timeout;');
      expect(btRes.rows[0].timeout).toBe(5000);

      // 4. foreign_keys == 1 (ON)
      const fkRes = await adapter.query<{ foreign_keys: number }>('PRAGMA foreign_keys;');
      expect(fkRes.rows[0].foreign_keys).toBe(1);

      await adapter.disconnect();
    });

    it('executes clean disconnect and immediately frees all Windows file locks without EBUSY', async () => {
      const dbPath = path.join(tempDir, 'ebusy-release-test.db');
      const adapter = new SQLiteAdapter();

      await adapter.connect({
        id: 'p-ebusy',
        name: 'EBUSY Test',
        dialect: 'sqlite',
        filePath: dbPath,
      });

      // Execute DDL, insert, and select to ensure active WAL and page locks
      await adapter.query('CREATE TABLE test_data (id INTEGER PRIMARY KEY, value TEXT);');
      await adapter.query("INSERT INTO test_data (value) VALUES ('sample 1'), ('sample 2');");
      const readRes = await adapter.query('SELECT COUNT(*) AS total FROM test_data;');
      expect(readRes.rows[0].total).toBe(2);

      // Close adapter
      await adapter.disconnect();
      expect(adapter.getStatus()).toBe('DISCONNECTED');

      // Immediate deletion must succeed on Windows (no lingering handles)
      expect(() => {
        fs.unlinkSync(dbPath);
        if (fs.existsSync(dbPath + '-wal')) fs.unlinkSync(dbPath + '-wal');
        if (fs.existsSync(dbPath + '-shm')) fs.unlinkSync(dbPath + '-shm');
      }).not.toThrow();

      expect(fs.existsSync(dbPath)).toBe(false);
    });

    it('survives rapid open-query-close loop on disk without file descriptor exhaustion', async () => {
      const dbPath = path.join(tempDir, 'rapid-cycle.db');

      for (let i = 0; i < 8; i++) {
        const adapter = new SQLiteAdapter();
        await adapter.connect({
          id: `cycle-${i}`,
          name: `Cycle ${i}`,
          dialect: 'sqlite',
          filePath: dbPath,
        });

        await adapter.query(`CREATE TABLE IF NOT EXISTS tbl_${i} (num INT);`);
        await adapter.query(`INSERT INTO tbl_${i} VALUES (${i});`);
        const res = await adapter.query<{ count: number }>(`SELECT COUNT(*) as count FROM tbl_${i};`);
        expect(res.rows[0].count).toBe(1);

        await adapter.disconnect();
      }

      // Final cleanup
      expect(() => {
        fs.unlinkSync(dbPath);
        if (fs.existsSync(dbPath + '-wal')) fs.unlinkSync(dbPath + '-wal');
        if (fs.existsSync(dbPath + '-shm')) fs.unlinkSync(dbPath + '-shm');
      }).not.toThrow();
    });

    it('rejects reserved Windows filenames with all case combinations and extensions', async () => {
      const reservedNames = ['con.db', 'PRN.sqlite', 'Aux.db', 'nul.craft', 'com1.db', 'LPT9.sqlite3'];

      for (const name of reservedNames) {
        const adapter = new SQLiteAdapter();
        const reservedPath = path.join(tempDir, name);

        await expect(
          adapter.connect({
            id: `res-${name}`,
            name,
            dialect: 'sqlite',
            filePath: reservedPath,
          })
        ).rejects.toThrow('Reserved Windows device filename not permitted');
      }
    });
  });

  // =========================================================================
  // 6. Cascade Profile Deletion, Invalid Session Handling & Mongo SSH Guard
  // =========================================================================
  describe('Dimension 6: ConnectionManager Cascade Deletion & Mongo SSH Guard', () => {
    it('automatically disconnects active session when profile is deleted', async () => {
      const store = new ProfileStore({ storageDir: tempDir });
      const connMgr = new ConnectionManager({ profileStore: store });

      const profile: ConnectionProfile = {
        id: 'cascade-del-prof',
        name: 'Cascade DB',
        dialect: 'sqlite',
        filePath: ':memory:',
      };
      await connMgr.saveProfile(profile, 'Secret123');

      const { sessionId } = await connMgr.connect('cascade-del-prof');
      expect(connMgr.getActiveSessions().length).toBe(1);

      // Delete profile while session is active
      await connMgr.deleteProfile('cascade-del-prof');

      // Assert session was automatically disconnected and removed
      expect(connMgr.getActiveSessions().length).toBe(0);
      expect(connMgr.getSession(sessionId)).toBeUndefined();
      expect(await store.getProfile('cascade-del-prof')).toBeUndefined();
      expect(await store.getPassword('cascade-del-prof')).toBeUndefined();
    });

    it('rejects listDatabases with non-existent session ID', async () => {
      const connMgr = new ConnectionManager();
      await expect(connMgr.listDatabases('non-existent-session-id')).rejects.toThrow(
        'Invalid session ID: non-existent-session-id'
      );
    });

    it('enforces MongoDB SSH Guard directConnection requirement', async () => {
      const {
        applyMongoSSHGuard,
        verifyMongoSSHGuard,
        MongoSSHGuardError,
      } = await import('../../src/main/services/tunnel/ssh-tunnel-manager');

      // 1. applyMongoSSHGuard sets directConnection to true when SSH enabled
      const applied = applyMongoSSHGuard({ sshEnabled: true });
      expect(applied.directConnection).toBe(true);
      expect(applied.sshTunnelActive).toBe(true);

      // 2. verifyMongoSSHGuard passes when directConnection is true
      expect(() =>
        verifyMongoSSHGuard({ sshTunnelActive: true, directConnection: true })
      ).not.toThrow();

      // 3. verifyMongoSSHGuard throws MongoSSHGuardError when directConnection is false over SSH
      expect(() =>
        verifyMongoSSHGuard({ sshTunnelActive: true, directConnection: false })
      ).toThrow(MongoSSHGuardError);

      // 4. verifyMongoSSHGuard passes when sshTunnelActive is false even if directConnection is false
      expect(() =>
        verifyMongoSSHGuard({ sshTunnelActive: false, directConnection: false })
      ).not.toThrow();
    });
  });
});
