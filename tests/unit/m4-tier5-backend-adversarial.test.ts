// @vitest-environment node
/**
 * Milestone 4 Tier 5 Backend Services & DDL White-Box Adversarial Hardening Suite
 *
 * Empirical verification & adversarial stress testing across 4 key dimensions:
 * 1. DDL Generators: PostgreSQL template/tablespace, MySQL charset injection, MongoDB collection injection, and Drop DDL quote breakout
 * 2. SQLite single-quote and special-character path escaping in ATTACH DATABASE statements
 * 3. History Logger concurrency, stream serialization, multiline parsing, and duration boundary resilience
 * 4. Connection Manager & SSH Tunnel race conditions, rapid cycling, idempotent teardown, and socket leaks
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as net from 'node:net';
import { DatabaseSync } from 'node:sqlite';

// DDL Generators
import {
  generatePostgresCreateDDL,
  generatePostgresDropDDL,
} from '../../src/main/services/database/ddl-generators/postgres-ddl';
import {
  generateSQLiteCreateDDL,
} from '../../src/main/services/database/ddl-generators/sqlite-ddl';
import {
  generateMySQLCreateDDL,
} from '../../src/main/services/database/ddl-generators/mysql-ddl';
import {
  generateMongoCreateDDL,
} from '../../src/main/services/database/ddl-generators/mongo-ddl';

// Services
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import {
  SSHTunnelSession,
} from '../../src/main/services/tunnel/ssh-tunnel-manager';
import { MockSSHClient } from '../mocks/ssh-mock';
import type { ConnectionProfile, ConnectionStatusEvent } from '../../src/shared/types/connection';

describe('Milestone 4: Tier 5 Backend & DDL Adversarial Hardening Suite', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = path.join(os.tmpdir(), `unwalldb-m4-challenger-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    fs.mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
    vi.restoreAllMocks();
  });

  // =========================================================================
  // Dimension 1: DDL Generators Injection, Escaping & Validation
  // =========================================================================
  describe('Dimension 1: DDL Generators Injection, Escaping & Validation', () => {
    it('GAP 1.1: verifies whether malicious template parameter triggers validation error or unescaped SQL injection', () => {
      const maliciousTemplate = 'template0; DROP DATABASE production_db; --';
      const result = generatePostgresCreateDDL({
        name: 'test_db',
        template: maliciousTemplate,
      });

      // ADVERSARIAL CONTRACT: Identifiers with semicolons, SQL comments, or injection vectors
      // MUST be rejected as invalid (isValid: false) with a clear validation error.
      expect(result.isValid).toBe(false);
      expect(result.validationErrors).toBeDefined();
      expect(result.validationErrors!.length).toBeGreaterThan(0);
      expect(result.sql).not.toContain('DROP DATABASE');
    });

    it('GAP 1.2: verifies whether malicious tablespace parameter triggers validation error or unescaped SQL injection', () => {
      const maliciousTablespace = 'pg_default; DROP SCHEMA public CASCADE; --';
      const result = generatePostgresCreateDDL({
        name: 'test_db',
        tablespace: maliciousTablespace,
      });

      // ADVERSARIAL CONTRACT: Malicious tablespace identifiers MUST be rejected.
      expect(result.isValid).toBe(false);
      expect(result.validationErrors).toBeDefined();
      expect(result.validationErrors!.length).toBeGreaterThan(0);
      expect(result.sql).not.toContain('DROP SCHEMA');
    });

    it('GAP 1.3: verifies whether whitespace or special characters in template/tablespace are rejected or quoted', () => {
      const result = generatePostgresCreateDDL({
        name: 'analytics_db',
        template: 'my template with spaces',
        tablespace: 'fast ssd storage',
      });

      // Raw unquoted spaces in TEMPLATE or TABLESPACE produce invalid PostgreSQL syntax:
      // "WITH TEMPLATE = my template with spaces" is a PostgreSQL syntax error.
      // The generator MUST either reject names with whitespace OR quote them properly.
      if (result.isValid) {
        expect(result.sql).toMatch(/TEMPLATE\s*=\s*("[^"]+"|\S+)/);
        expect(result.sql).not.toMatch(/TEMPLATE\s*=\s*my\s+template/);
      } else {
        expect(result.validationErrors).toBeDefined();
      }
    });

    it('GAP 1.4: verifies whether PostgreSQL drop DDL prevents double-quote escape injection', () => {
      const maliciousName = 'prod" WITH (FORCE); DROP TABLE users; --';
      const dropSql = generatePostgresDropDDL(maliciousName);

      // If maliciousName contains unescaped double quotes, it breaks out of "name":
      // DROP DATABASE "prod" WITH (FORCE); DROP TABLE users; --";
      // It should either escape quotes as "" or validate against malicious characters.
      expect(dropSql).not.toBe(`DROP DATABASE "${maliciousName}";`);
    });

    it('GAP 1.5: verifies whether MySQL charset injection is prevented when collation is not provided', () => {
      const maliciousCharset = 'utf8mb4; DROP TABLE users; --';
      const result = generateMySQLCreateDDL({
        name: 'safe_db',
        charset: maliciousCharset,
      });

      // When collation is not provided, charset MUST still be validated against whitelist
      expect(result.isValid).toBe(false);
      expect(result.validationErrors).toBeDefined();
      expect(result.sql).not.toContain('DROP TABLE');
    });

    it('GAP 1.6: verifies whether MongoDB initialCollection prevents double-quote script injection', () => {
      const maliciousCollection = 'coll"; db.dropDatabase(); //';
      const result = generateMongoCreateDDL({
        name: 'audit_db',
        initialCollection: maliciousCollection,
      });

      // initialCollection must not permit unescaped double quotes breaking out into JS commands
      expect(result.isValid).toBe(false);
      expect(result.validationErrors).toBeDefined();
      expect(result.sql).not.toContain('db.dropDatabase()');
    });
  });

  // =========================================================================
  // Dimension 2: SQLite Single Quote Path Escaping in ATTACH DATABASE
  // =========================================================================
  describe('Dimension 2: SQLite Single Quote Path Escaping in ATTACH DATABASE', () => {
    it('GAP 2.1: empirical test - validates that single-quote in filePath is escaped with double single-quotes', () => {
      // Common Windows user directory containing an apostrophe: C:\Users\O'Connor\data.db
      const pathWithSingleQuote = "C:\\Users\\O'Connor\\AppData\\Local\\unwalldb\\database.db";
      const result = generateSQLiteCreateDDL({
        name: 'users_db',
        filePath: pathWithSingleQuote,
      });

      // ADVERSARIAL CONTRACT: In SQLite string literals ('...'), single quotes MUST be escaped as ''
      // E.g.: ATTACH DATABASE 'C:/Users/O''Connor/AppData/Local/unwalldb/database.db' AS "users_db";
      // Without escaping, the SQL is invalid syntax: 'C:/Users/O'Connor/...'
      expect(result.sql).toContain("O''Connor");
      expect(result.sql).not.toContain("O'Connor");
    });

    it('GAP 2.2: empirical proof - unescaped single quote causes real SQLite engine syntax error', () => {
      // Create a temporary database file in a path with a single quote to prove engine behavior
      const oconnorDir = path.join(tempDir, "O'Connor");
      fs.mkdirSync(oconnorDir, { recursive: true });
      const dbFile = path.join(oconnorDir, 'test.db');

      // Initialize empty SQLite file
      const initDb = new DatabaseSync(dbFile);
      initDb.exec('CREATE TABLE dummy (id INTEGER);');
      initDb.close();

      // Main DB to execute ATTACH DATABASE
      const mainDb = new DatabaseSync(':memory:');

      // 1. Unescaped statement (current buggy generator output):
      const unescapedSql = `ATTACH DATABASE '${dbFile.replace(/\\/g, '/')}' AS "attached_db";`;
      expect(() => {
        mainDb.exec(unescapedSql);
      }).toThrow(/syntax error/i);

      // 2. Escaped statement (standard SQL compliant output):
      const escapedSql = `ATTACH DATABASE '${dbFile.replace(/\\/g, '/').replace(/'/g, "''")}' AS "attached_db";`;
      expect(() => {
        mainDb.exec(escapedSql);
      }).not.toThrow();

      mainDb.close();
    });

    it('GAP 2.3: verifies whether filePath SQL injection vector in ATTACH DATABASE is escaped', () => {
      const injectionPath = "C:\\data\\db.sqlite' AS injected; DROP TABLE users; --";
      const result = generateSQLiteCreateDDL({
        name: 'my_db',
        filePath: injectionPath,
      });

      // If single quotes are escaped or path is validated, malicious statement breakout is impossible
      if (result.isValid) {
        expect(result.sql).toContain("'' AS injected");
      } else {
        expect(result.validationErrors).toBeDefined();
      }
    });

    it('GAP 2.4: verifies whether database alias name in SQLite prevents double-quote breakout', () => {
      const maliciousAlias = 'my_db" AS stolen; DROP TABLE secret; --';
      const result = generateSQLiteCreateDDL({
        name: maliciousAlias,
        filePath: ':memory:',
      });

      // Alias name should either be sanitized/rejected or quotes escaped
      expect(result.isValid).toBe(false);
    });
  });

  // =========================================================================
  // Dimension 3: History Logger Stress, Concurrency & Stream Lifecycle
  // =========================================================================
  describe('Dimension 3: History Logger Stress, Concurrency & Edge Cases', () => {
    it('stress: executes 100 concurrent async writes without line corruption or lost logs', async () => {
      const logDir = path.join(tempDir, 'stress_logs');
      const logger = new HistoryLogger({
        logDirectory: logDir,
        logFileName: 'ConcurrentHistory.txt',
      });

      const writeCount = 100;
      const promises: Promise<void>[] = [];

      for (let i = 0; i < writeCount; i++) {
        promises.push(
          logger.logSuccess(`worker_session_${i % 5}`, 'postgres', i * 2, `SELECT ${i} /* concurrent test */;`)
        );
      }

      await Promise.all(promises);

      const logs = await logger.readRecentLogs(writeCount * 2);
      expect(logs.length).toBe(writeCount);

      // Verify every sequence ID is present and intact
      for (let i = 0; i < writeCount; i++) {
        const found = logs.some((l) => l.includes(`SELECT ${i} /* concurrent test */;`));
        expect(found).toBe(true);
      }
    });

    it('handles deeply nested non-existent directory auto-creation recursively', async () => {
      const deepPath = path.join(tempDir, 'deep', 'level1', 'level2', 'level3', 'logs', 'audit.log');
      const logger = new HistoryLogger(deepPath);

      await logger.logSuccess('deep_session', 'sqlite', 12, 'PRAGMA integrity_check;');

      expect(fs.existsSync(deepPath)).toBe(true);
      const content = fs.readFileSync(deepPath, 'utf8');
      expect(content).toContain('PRAGMA integrity_check;');
    });

    it('GAP 3.1: verifies multiline SQL formatting does not corrupt line-based log reader', async () => {
      const logDir = path.join(tempDir, 'multiline_logs');
      const logger = new HistoryLogger({
        logDirectory: logDir,
        logFileName: 'Multiline.txt',
      });

      const multilineQuery = 'SELECT users.id,\n  users.name,\n  orders.total\nFROM users\nJOIN orders ON users.id = orders.user_id;';
      await logger.logSuccess('app_session', 'postgres', 25, multilineQuery);

      const logs = await logger.readRecentLogs(10);
      // ADVERSARIAL CONTRACT: Logging 1 query must produce exactly 1 log record in readRecentLogs.
      // If newlines in the query are not collapsed or escaped, readRecentLogs parses it as 5 separate records!
      expect(logs.length).toBe(1);
    });

    it('GAP 3.2: verifies handling of boundary and invalid durationMs values (NaN, negative, float)', () => {
      const logger = new HistoryLogger({
        logDirectory: tempDir,
        logFileName: 'DurationTest.txt',
      });

      const nanEntry = logger.formatEntry({
        sessionOrProfile: 's1',
        dialect: 'mysql',
        durationMs: NaN,
        sqlOrCommand: 'SELECT 1;',
      });
      // In JS, Math.max(0, Math.round(NaN)) produces NaN!
      // The logger should produce a valid number (e.g. 0ms), never "NaNms"
      expect(nanEntry).not.toContain('NaNms');
      expect(nanEntry).toContain('0ms');

      const negativeEntry = logger.formatEntry({
        sessionOrProfile: 's2',
        dialect: 'mysql',
        durationMs: -50,
        sqlOrCommand: 'SELECT 2;',
      });
      expect(negativeEntry).toContain('(Duration: 0ms)');
    });

    it('handles concurrent clearLogs and log operations without unhandled promise rejections', async () => {
      const logDir = path.join(tempDir, 'race_logs');
      const logger = new HistoryLogger({
        logDirectory: logDir,
        logFileName: 'RaceHistory.txt',
      });

      const ops: Promise<void>[] = [];
      for (let i = 0; i < 20; i++) {
        ops.push(logger.logSuccess(`s_${i}`, 'sqlite', 1, `SELECT ${i};`));
        if (i === 10) {
          ops.push(logger.clearLogs());
        }
      }

      await expect(Promise.all(ops)).resolves.not.toThrow();
    });
  });

  // =========================================================================
  // Dimension 4: Connection Manager & SSH Tunnel Edge Cases & Race Conditions
  // =========================================================================
  describe('Dimension 4: Connection Manager & SSH Tunnel Edge Cases', () => {
    let mockClient: MockSSHClient;

    beforeEach(() => {
      mockClient = new MockSSHClient();
    });

    afterEach(() => {
      mockClient.destroy();
    });

    it('GAP 4.1: verifies SSHTunnelSession.stop() is idempotent under concurrent invocation', async () => {
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.unwalldb.internal',
        port: 22,
        user: 'tunnel_user',
        authType: 'password',
        password: 'secret_password',
        targetHost: '10.0.0.50',
        targetPort: 5432,
        localPort: 0,
        clientFactory: () => mockClient,
      });

      await session.start();
      expect(session.isActive).toBe(true);

      // ADVERSARIAL CONTRACT: Concurrent stop() calls on net.Server must not throw TypeError / ERR_SERVER_NOT_RUNNING
      await expect(
        Promise.all([session.stop(), session.stop(), session.stop()])
      ).resolves.not.toThrow();

      expect(session.isActive).toBe(false);
      expect(session.localPort).toBe(0);
    });

    it('cleans up client socket references on abrupt socket client destruction', async () => {
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.unwalldb.internal',
        port: 22,
        user: 'tunnel_user',
        authType: 'password',
        password: 'secret_password',
        targetHost: '10.0.0.50',
        targetPort: 3306,
        localPort: 0,
        clientFactory: () => mockClient,
      });

      const endpoint = await session.start();

      // Open a live socket to local forwarder port
      const clientSocket = net.connect({ host: endpoint.localHost, port: endpoint.localPort });

      await new Promise<void>((resolve) => {
        clientSocket.on('connect', () => resolve());
      });

      expect(session.getStatus().activeConnectionCount).toBe(1);

      // Abruptly destroy socket from client end
      clientSocket.destroy();

      // Allow event loop to process close/error callbacks
      await new Promise((r) => setTimeout(r, 50));

      expect(session.getStatus().activeConnectionCount).toBe(0);

      await session.stop();
    });

    it('handles fatal SSH drop by terminating active client sockets and updating status', async () => {
      const session = new SSHTunnelSession({
        enabled: true,
        host: 'bastion.unwalldb.internal',
        port: 22,
        user: 'tunnel_user',
        authType: 'password',
        password: 'secret_password',
        targetHost: '10.0.0.50',
        targetPort: 3306,
        localPort: 0,
        clientFactory: () => mockClient,
      });

      const endpoint = await session.start();
      const clientSocket = net.connect({ host: endpoint.localHost, port: endpoint.localPort });

      let socketClosed = false;
      clientSocket.on('close', () => {
        socketClosed = true;
      });

      await new Promise<void>((resolve) => {
        clientSocket.on('connect', () => resolve());
      });

      expect(session.isActive).toBe(true);

      // Trigger fatal SSH disconnect
      mockClient.emit('close');

      await new Promise((r) => setTimeout(r, 50));

      expect(session.isActive).toBe(false);
      expect(socketClosed).toBe(true);

      await session.stop();
    });

    it('verifies ConnectionManager 5-state lifecycle transitions on failed connection', async () => {
      const cm = new ConnectionManager();
      const statuses: ConnectionStatusEvent[] = [];

      cm.onStatusChange((evt) => {
        statuses.push(evt);
      });

      // Point to localhost closed port 1 to immediately trigger ECONNREFUSED without long TCP timeout
      const badProfile: ConnectionProfile = {
        id: 'bad-profile',
        name: 'Refused Connection Host',
        dialect: 'mysql',
        host: '127.0.0.1',
        port: 1,
        username: 'root',
        password: 'wrong',
      };

      await cm.saveProfile(badProfile);

      // Should fail and emit CONNECTING then ERROR
      await expect(cm.connect(badProfile.id!)).rejects.toThrow();

      const statusNames = statuses.map((s) => s.status);
      expect(statusNames).toContain('CONNECTING');
      expect(statusNames).toContain('ERROR');

      // ADVERSARIAL CONTRACT: When connection attempt fails, no phantom active session must be retained
      expect(cm.getActiveSessions().length).toBe(0);
    });

    it('GAP 4.3: rapid connect and disconnect cycle does not leave dangling sessions or open locks', async () => {
      const cm = new ConnectionManager();

      const sqliteProfile: ConnectionProfile = {
        id: 'fast-cycle-sqlite',
        name: 'Rapid Cycle DB',
        dialect: 'sqlite',
        filePath: ':memory:',
      };

      await cm.saveProfile(sqliteProfile);

      // Rapidly connect, get session, disconnect
      const { sessionId } = await cm.connect(sqliteProfile.id!);
      expect(cm.getSession(sessionId)).toBeDefined();

      await cm.disconnect(sessionId);
      expect(cm.getSession(sessionId)).toBeUndefined();
      expect(cm.getActiveSessions().length).toBe(0);

      // Calling disconnect a second time on the already disconnected session should be a safe no-op
      await expect(cm.disconnect(sessionId)).resolves.not.toThrow();
    });
  });
});
