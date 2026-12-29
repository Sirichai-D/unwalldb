import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { DatabaseSync } from 'node:sqlite';
import * as path from 'node:path';
import * as fs from 'node:fs';

describe('Empirical Challenger Re-verification: TableManager Remediation Hardening', () => {
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let tableManager: TableManager;
  let sessionId: string;
  let dbSync: DatabaseSync;
  const tempLogPath = path.join(process.cwd(), 'tests', 'fixtures', 'temp_reverify_logs', 'LogHistory.txt');

  beforeEach(async () => {
    fs.mkdirSync(path.dirname(tempLogPath), { recursive: true });
    historyLogger = new HistoryLogger(tempLogPath);
    connectionManager = new ConnectionManager();

    dbSync = new DatabaseSync(':memory:');
    dbSync.exec(`
      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        balance REAL NOT NULL,
        secret_notes TEXT
      );
      INSERT INTO accounts (username, balance, secret_notes) VALUES
        ('alice', 1000.50, 'confidential_alice'),
        ('bob', 250.00, 'confidential_bob'),
        ('charlie', 50.75, NULL);

      CREATE TABLE confidential_vault (
        key TEXT PRIMARY KEY,
        val TEXT
      );
      INSERT INTO confidential_vault VALUES ('master_key', 'super_secret_token_12345');
    `);

    const mockAdapter: any = {
      connect: async () => {},
      disconnect: async () => {},
      query: async (sql: string, params?: any[]) => {
        const trimmed = sql.trim();
        if (/^SELECT\s+/i.test(trimmed) || /^PRAGMA\s+/i.test(trimmed)) {
          const stmt = dbSync.prepare(sql);
          const rows = stmt.all(...(params || []));
          return { rows, rowCount: rows.length };
        } else {
          const stmt = dbSync.prepare(sql);
          const res = stmt.run(...(params || []));
          return {
            rows: [],
            rowCount: Number(res.changes),
            affectedRows: Number(res.changes),
            insertId: Number(res.lastInsertRowid),
          };
        }
      },
      testConnection: async () => ({ success: true, latencyMs: 1 }),
      listDatabases: async () => ['main'],
      listTables: async () => ['accounts', 'confidential_vault'],
    };

    const session: any = {
      id: 'reverify-session-id',
      profile: {
        id: 'reverify-profile',
        name: 'Reverify SQLite',
        dialect: 'sqlite',
        host: ':memory:',
        port: 0,
        database: 'main',
        username: 'reverify_user',
        environment: 'development',
      },
      adapter: mockAdapter,
      status: 'connected',
      connectedAt: new Date(),
    };

    (connectionManager as any).sessions.set(session.id, session);
    sessionId = session.id;

    tableManager = new TableManager(connectionManager, historyLogger);
  });

  afterEach(async () => {
    try {
      dbSync.close();
    } catch {}
    if (fs.existsSync(tempLogPath)) {
      try {
        fs.unlinkSync(tempLogPath);
        fs.rmdirSync(path.dirname(tempLogPath));
      } catch {}
    }
  });

  describe('1. Adversarial Operator Injection Attack Battery', () => {
    const maliciousOperators = [
      "= 0 OR (SELECT COUNT(*) FROM confidential_vault) > 0 OR 1 =",
      "= 0 UNION SELECT 1, 'hacked', 9999, 'leak' --",
      "= 1; DROP TABLE accounts; --",
      "LIKE '%' OR 1=1 --",
      "!= 0; ATTACH DATABASE 'evil.db' AS evil; --",
      "BETWEEN 1 AND 10",
      "REGEXP '.*'",
      "RLIKE '.*'",
      "GLOB '*'",
      "MATCH 'query'",
      "IS NOT DISTINCT FROM",
      "|| (SELECT val FROM confidential_vault) ||",
      "; DELETE FROM accounts; --",
      "/* inline comment */ =",
      "-- sql comment\n=",
      "'\"; DROP TABLE accounts; --",
      "operator_that_does_not_exist",
      "",
      "   ",
      "\n\t  ",
      null as any,
      undefined as any,
      12345 as any,
      ["="] as any,
      { "$gt": "" } as any,
      { toString: () => "= 1 OR 1=1" } as any,
    ];

    for (const [idx, op] of maliciousOperators.entries()) {
      it(`blocks malicious operator payload #${idx + 1}: ${typeof op === 'string' ? op.slice(0, 30) : String(op)}`, async () => {
        const res = await tableManager.queryTableData({
          sessionId,
          database: '',
          table: 'accounts',
          filters: [{ column: 'id', operator: op, value: 1 }],
        });

        // The query MUST succeed without syntax errors or unhandled rejections
        expect(res).toBeDefined();
        // The table must remain intact (no DROP or DELETE executed)
        const check = dbSync.prepare('SELECT COUNT(*) AS c FROM accounts;').get() as any;
        expect(check.c).toBe(3);

        // Verify confidential_vault was never queried or touched
        const vaultCheck = dbSync.prepare('SELECT COUNT(*) AS c FROM confidential_vault;').get() as any;
        expect(vaultCheck.c).toBe(1);

        // Crucial verification: Check execution log to ensure unallowed operator was NOT injected into SQL
        const logContent = fs.existsSync(tempLogPath) ? fs.readFileSync(tempLogPath, 'utf8') : '';
        if (typeof op === 'string' && op.includes('confidential_vault')) {
          expect(logContent).not.toContain('confidential_vault');
        }
      });
    }

    it('boolean side-channel differentiation test: invalid operators never alter filter outcome', async () => {
      // Before fix: true-subquery returned 3 rows, false-subquery returned 0 rows (Boolean Side-Channel Leak)
      const trueInjection = "= 0 OR (SELECT COUNT(*) FROM confidential_vault WHERE key='master_key') = 1 OR 1 =" as any;
      const falseInjection = "= 0 OR (SELECT COUNT(*) FROM confidential_vault WHERE key='non_existent_key') = 1 OR 1 =" as any;

      const resTrue = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'accounts',
        filters: [{ column: 'id', operator: trueInjection, value: 1 }],
      });

      const resFalse = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'accounts',
        filters: [{ column: 'id', operator: falseInjection, value: 1 }],
      });

      // Both must behave identically (both invalid operators skipped, full table returned)
      // Proving that boolean side-channel data extraction is 100% neutralized!
      expect(resTrue.rows.length).toBe(3);
      expect(resFalse.rows.length).toBe(3);
      expect(resTrue.totalRowCount).toBe(3);
      expect(resFalse.totalRowCount).toBe(3);
    });

    it('legitimate operators with varying whitespace and casing continue to work securely', async () => {
      const validCases: Array<{ op: any; val: any; expectedCount: number }> = [
        { op: '=', val: 1, expectedCount: 1 },
        { op: ' = ', val: 1, expectedCount: 1 },
        { op: '\n=\n', val: 1, expectedCount: 1 },
        { op: '!=', val: 1, expectedCount: 2 },
        { op: '>', val: 1, expectedCount: 2 },
        { op: '>=', val: 2, expectedCount: 2 },
        { op: '<', val: 2, expectedCount: 1 },
        { op: '<=', val: 2, expectedCount: 2 },
        { op: 'like', val: '%alice%', expectedCount: 1 },
        { op: 'LIKE', val: 'bob', expectedCount: 1 },
        { op: 'contains', val: 'char', expectedCount: 1 },
        { op: 'NOT LIKE', val: '%alice%', expectedCount: 2 },
        { op: 'in', val: [1, 2], expectedCount: 2 },
        { op: 'IN', val: '2, 3', expectedCount: 2 },
        { op: 'NOT IN', val: [1], expectedCount: 2 },
        { op: 'IS NULL', val: null, expectedCount: 1 }, // charlie has secret_notes NULL
        { op: 'IS NOT NULL', val: null, expectedCount: 2 }, // alice & bob have secret_notes
      ];

      for (const item of validCases) {
        const col = item.op.toUpperCase().includes('NULL') ? 'secret_notes' : (item.op.toUpperCase().includes('LIKE') || item.op.toUpperCase().includes('CONTAINS') ? 'username' : 'id');
        const res = await tableManager.queryTableData({
          sessionId,
          database: '',
          table: 'accounts',
          filters: [{ column: col, operator: item.op, value: item.val }],
        });
        expect(res.rows.length).toBe(item.expectedCount);
      }
    });
  });

  describe('2. Unhandled Rejection Resilience: updateTableRow', () => {
    it('returns structured failure when both primaryKeyValues and oldValues are empty objects', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'accounts',
        changes: { balance: 999 },
        primaryKeyValues: {},
        oldValues: {},
      });

      expect(res.success).toBe(false);
      expect(res.affectedRows).toBe(0);
      expect(res.error).toBe("Cannot update table 'accounts' without primary key or old values");
    });

    it('returns structured failure when primaryKeyValues is undefined and oldValues is undefined', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'accounts',
        changes: { balance: 999 },
        primaryKeyValues: undefined as any,
        oldValues: undefined as any,
      });

      expect(res.success).toBe(false);
      expect(res.affectedRows).toBe(0);
      expect(res.error).toBe("Cannot update table 'accounts' without primary key or old values");
    });

    it('returns structured failure when table does not exist', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'non_existent_table_xyz',
        changes: { balance: 999 },
        primaryKeyValues: { id: 1 },
      });

      expect(res.success).toBe(false);
      expect(res.affectedRows).toBe(0);
      expect(res.error).toContain('no such table');
    });

    it('returns structured failure when column does not exist', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'accounts',
        changes: { ghost_column_abc: 123 },
        primaryKeyValues: { id: 1 },
      });

      expect(res.success).toBe(false);
      expect(res.affectedRows).toBe(0);
      expect(res.error).toContain('no such column');
    });

    it('returns success: true with affectedRows 0 when changes is empty', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'accounts',
        changes: {},
        primaryKeyValues: { id: 1 },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(0);
      expect(res.sqlExecuted).toBe('');
    });
  });

  describe('3. Unhandled Rejection Resilience: deleteTableRows', () => {
    it('returns safe error when pkList contains [{}] (empty PK object)', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'accounts', [{}]);
      expect(res.success).toBe(false);
      expect(res.affectedRows).toBe(0);
      expect(res.error).toBe('No valid primary keys provided');
    });

    it('returns safe error when pkList contains multiple empty objects [{}, {}]', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'accounts', [{}, {}]);
      expect(res.success).toBe(false);
      expect(res.affectedRows).toBe(0);
      expect(res.error).toBe('No valid primary keys provided');
    });

    it('returns safe error when pkList contains [null]', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'accounts', [null as any]);
      expect(res.success).toBe(false);
      expect(res.affectedRows).toBe(0);
      expect(res.error).toBe('No valid primary keys provided');
    });

    it('returns success: true with affectedRows 0 when pkList is empty array []', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'accounts', []);
      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(0);
      expect(res.sqlExecuted).toBe('');
    });

    it('returns success: true with affectedRows 0 when pkList is null or undefined', async () => {
      const resNull = await tableManager.deleteTableRows(sessionId, '', 'accounts', null as any);
      expect(resNull.success).toBe(true);
      expect(resNull.affectedRows).toBe(0);

      const resUndef = await tableManager.deleteTableRows(sessionId, '', 'accounts', undefined as any);
      expect(resUndef.success).toBe(true);
      expect(resUndef.affectedRows).toBe(0);
    });

    it('returns structured failure when table does not exist', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'missing_table', [{ id: 1 }]);
      expect(res.success).toBe(false);
      expect(res.affectedRows).toBe(0);
      expect(res.error).toContain('no such table');
    });

    it('safely deletes rows using single PK batch without SQL injection', async () => {
      await tableManager.deleteTableRows(sessionId, '', 'accounts', [
        { id: "1; DROP TABLE accounts; --" as any },
      ]);
      // The parameter is treated as string "1; DROP TABLE...", no row matches, table is NOT dropped
      const check = dbSync.prepare('SELECT COUNT(*) AS c FROM accounts;').get() as any;
      expect(check.c).toBe(3);
    });

    it('successfully deletes multiple valid rows with single PK', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'accounts', [{ id: 1 }, { id: 2 }]);
      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(2);

      const check = dbSync.prepare('SELECT COUNT(*) AS c FROM accounts;').get() as any;
      expect(check.c).toBe(1);
    });
  });
});
