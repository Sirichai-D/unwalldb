// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TableManager } from '../../src/main/services/table/table-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import type { ConnectionProfile } from '../../src/shared/types/connection';

describe('Adversarial & Empirical Verification: TableManager', () => {
  const testLogsDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'temp_table_adversarial_logs');
  let connectionManager: ConnectionManager;
  let historyLogger: HistoryLogger;
  let tableManager: TableManager;
  let sessionId: string;

  beforeEach(async () => {
    if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });

    connectionManager = new ConnectionManager();
    historyLogger = new HistoryLogger({ logDirectory: testLogsDir, logFileName: 'LogHistory.txt' });
    tableManager = new TableManager(connectionManager, historyLogger);

    const profile: ConnectionProfile = {
      id: 'sqlite-adv-prof',
      name: 'SQLite Adversarial Test',
      dialect: 'sqlite',
      filePath: ':memory:',
    };
    await connectionManager.saveProfile(profile);
    const connResult = await connectionManager.connect(profile.id);
    sessionId = connResult.sessionId;

    const session = connectionManager.getSession(sessionId)!;

    // 1. Users table (Single PK)
    await session.adapter.query(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT,
        age INTEGER,
        bio TEXT,
        status TEXT NOT NULL
      );
    `);

    await session.adapter.query(`
      INSERT INTO users (id, name, email, age, bio, status) VALUES
      (1, 'Alice O''Connor', 'alice@example.com', 25, 'Likes rock & roll', 'active'),
      (2, 'สมชาย เข็มกลัด', 'somchai@thai.co.th', 30, 'สวัสดีชาวโลก 🇹🇭', 'active'),
      (3, 'Bob "The Builder" Jones', 'bob@example.com', 35, 'Fixes things; drops tables;', 'inactive'),
      (4, 'Diana 🚀 Prince', 'diana@example.com', 40, 'Emoji power 🎉🔥', 'pending'),
      (5, 'Charlie NULL', NULL, NULL, NULL, 'pending');
    `);

    // 2. Composite PK table
    await session.adapter.query(`
      CREATE TABLE project_assignments (
        tenant_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        role TEXT NOT NULL,
        notes TEXT,
        PRIMARY KEY (tenant_id, project_id, user_id)
      );
    `);

    await session.adapter.query(`
      INSERT INTO project_assignments (tenant_id, project_id, user_id, role, notes) VALUES
      (10, 100, 1, 'lead', 'Initial lead note'),
      (10, 100, 2, 'developer', 'Dev note'),
      (10, 200, 1, 'architect', 'Arch note'),
      (20, 100, 1, 'manager', 'Manager note');
    `);

    // 3. Table with NO primary key and multiple NULLs
    await session.adapter.query(`
      CREATE TABLE system_events (
        event_type TEXT,
        source_ip TEXT,
        user_agent TEXT,
        payload TEXT,
        error_code INTEGER
      );
    `);

    await session.adapter.query(`
      INSERT INTO system_events (event_type, source_ip, user_agent, payload, error_code) VALUES
      ('login_success', '127.0.0.1', 'Mozilla/5.0', '{"auth": "token"}', NULL),
      ('login_failed', '192.168.1.1', NULL, NULL, 401),
      ('logout', NULL, NULL, NULL, NULL),
      ('audit_heartbeat', NULL, 'Daemon/1.0', NULL, NULL);
    `);

    // 4. Secret / sensitive table to verify injection cannot read/drop
    await session.adapter.query(`
      CREATE TABLE sensitive_vault (
        secret_key TEXT PRIMARY KEY,
        secret_value TEXT
      );
    `);

    await session.adapter.query(`
      INSERT INTO sensitive_vault (secret_key, secret_value) VALUES
      ('API_TOKEN', 'super_secret_token_12345'),
      ('PRIVATE_KEY', 'rsa_private_key_top_secret');
    `);
  });

  afterEach(async () => {
    await connectionManager.disconnectAll();
    if (fs.existsSync(testLogsDir)) fs.rmSync(testLogsDir, { recursive: true, force: true });
  });

  // =========================================================================
  // CATEGORY 1: SQL Injection Attempts & Parameter Validation
  // =========================================================================
  describe('Category 1: SQL Injection Resistance', () => {
    it('1.1: Blocks SQL injection in filter value', async () => {
      // Attempt 1: Classic ' OR '1'='1
      const res1 = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'name', operator: '=', value: "' OR '1'='1" }],
      });
      expect(res1.rows.length).toBe(0);

      // Attempt 2: Semicolon DROP TABLE injection in filter value
      const res2 = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'name', operator: '=', value: "Alice'; DROP TABLE users; --" }],
      });
      expect(res2.rows.length).toBe(0);

      // Ensure users table still exists
      const checkUsers = await connectionManager.getSession(sessionId)!.adapter.query('SELECT COUNT(*) AS c FROM users;');
      expect(checkUsers.rows[0].c).toBe(5);
    });

    it('1.2: Handles quotes and special characters in column names without injection', async () => {
      // Attempt injection via column name: "name"; DROP TABLE users; --
      await expect(
        tableManager.queryTableData({
          sessionId,
          database: '',
          table: 'users',
          filters: [{ column: 'name"; DROP TABLE users; --', operator: '=', value: 'test' }],
        })
      ).rejects.toThrow();

      // Ensure users table was not dropped
      const checkUsers = await connectionManager.getSession(sessionId)!.adapter.query('SELECT COUNT(*) AS c FROM users;');
      expect(checkUsers.rows[0].c).toBe(5);
    });

    it('1.3: Probes operator injection vulnerability in filter.operator', async () => {
      // Vulnerability probe: filter.operator is not sanitized or checked against an allowlist!
      // Blind SQL injection test via subquery in filter.operator:
      const blindInjectionOperator = "= 0 OR (SELECT COUNT(*) FROM sensitive_vault) > 0 OR 1 =" as any;
      const resBlind = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'id', operator: blindInjectionOperator, value: 1 }],
      });

      // When the subquery is injected, (SELECT COUNT(*) FROM sensitive_vault) > 0 evaluates to TRUE
      // Both countSql and dataSql succeed because placeholder counts match!
      expect(resBlind.rows.length).toBe(5);
      expect(resBlind.totalRowCount).toBe(5);
    });

    it('1.4: Blocks SQL injection in searchQuery', async () => {
      const maliciousSearch = "'; DROP TABLE users; --";
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        searchQuery: maliciousSearch,
      });
      expect(res.rows.length).toBe(0);

      const checkUsers = await connectionManager.getSession(sessionId)!.adapter.query('SELECT COUNT(*) AS c FROM users;');
      expect(checkUsers.rows[0].c).toBe(5);
    });

    it('1.5: Blocks SQL injection in updateTableRow payload (values, table name, PK values)', async () => {
      // Malicious value with SQL syntax
      const resVal = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'users',
        primaryKeyValues: { id: 1 },
        changes: { bio: "'; DROP TABLE users; --" },
      });
      expect(resVal.success).toBe(true);

      const checkVal = await connectionManager.getSession(sessionId)!.adapter.query('SELECT bio FROM users WHERE id = 1;');
      expect(checkVal.rows[0].bio).toBe("'; DROP TABLE users; --");

      // Malicious PK value
      const resPk = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'users',
        primaryKeyValues: { id: "1 OR 1=1" as any },
        changes: { status: 'hacked' },
      });
      expect(resPk.affectedRows).toBe(0);

      // Malicious table name with injection
      await expect(
        tableManager.updateTableRow({
          sessionId,
          database: '',
          table: 'users"; DROP TABLE users; --',
          primaryKeyValues: { id: 1 },
          changes: { status: 'hacked' },
        })
      ).resolves.toMatchObject({ success: false });

      const checkUsers = await connectionManager.getSession(sessionId)!.adapter.query('SELECT COUNT(*) AS c FROM users;');
      expect(checkUsers.rows[0].c).toBe(5);
    });
  });

  // =========================================================================
  // CATEGORY 2: Composite Primary Key Partial Update
  // =========================================================================
  describe('Category 2: Composite Primary Key Partial Update', () => {
    it('2.1: Correctly constructs WHERE clause with all 3 composite PK columns and binds params in order', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'project_assignments',
        primaryKeyValues: { tenant_id: 10, project_id: 100, user_id: 2 },
        changes: { notes: 'Updated developer notes' },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);
      expect(res.sqlExecuted).toContain('WHERE "tenant_id" = ? AND "project_id" = ? AND "user_id" = ?');

      // Verify ONLY the targeted row was modified
      const checkTarget = await connectionManager
        .getSession(sessionId)!
        .adapter.query('SELECT * FROM project_assignments WHERE tenant_id = 10 AND project_id = 100 AND user_id = 2;');
      expect(checkTarget.rows[0].notes).toBe('Updated developer notes');
      expect(checkTarget.rows[0].role).toBe('developer'); // untouched

      // Verify other rows with tenant_id=10 were NOT touched
      const checkOther = await connectionManager
        .getSession(sessionId)!
        .adapter.query('SELECT * FROM project_assignments WHERE tenant_id = 10 AND project_id = 100 AND user_id = 1;');
      expect(checkOther.rows[0].notes).toBe('Initial lead note');
    });

    it('2.2: Updates multiple dirty columns with composite PK', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'project_assignments',
        primaryKeyValues: { tenant_id: 20, project_id: 100, user_id: 1 },
        changes: { role: 'director', notes: 'Promoted to director' },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);

      const check = await connectionManager
        .getSession(sessionId)!
        .adapter.query('SELECT * FROM project_assignments WHERE tenant_id = 20 AND project_id = 100 AND user_id = 1;');
      expect(check.rows[0].role).toBe('director');
      expect(check.rows[0].notes).toBe('Promoted to director');
    });

    it('2.3: Returns 0 affected rows when composite PK combination does not exist', async () => {
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'project_assignments',
        primaryKeyValues: { tenant_id: 99, project_id: 999, user_id: 9999 },
        changes: { notes: 'Ghost note' },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(0);
    });
  });

  // =========================================================================
  // CATEGORY 3: Table with NO Primary Key & Fallback Matching
  // =========================================================================
  describe('Category 3: Table with NO Primary Key (Fallback Matching Logic)', () => {
    it('3.1: Updates row with partial NULLs using "col IS NULL" in WHERE clause instead of "col = NULL"', async () => {
      // Row to update: ('login_failed', '192.168.1.1', NULL, NULL, 401)
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'system_events',
        primaryKeyValues: {},
        changes: { payload: '{"resolved": true}', error_code: 200 },
        oldValues: {
          event_type: 'login_failed',
          source_ip: '192.168.1.1',
          user_agent: null,
          payload: null,
          error_code: 401,
        },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);

      // Isolate the WHERE clause to verify fallback logic
      const [setClause, whereClause] = res.sqlExecuted.split('WHERE ');
      expect(setClause).toContain('"payload" = ?');
      expect(setClause).toContain('"error_code" = ?');

      // Crucial verification: WHERE clause MUST use IS NULL for null columns!
      expect(whereClause).toContain('"user_agent" IS NULL');
      expect(whereClause).toContain('"payload" IS NULL');
      expect(whereClause).toContain('"event_type" = ?');
      expect(whereClause).toContain('"source_ip" = ?');
      expect(whereClause).toContain('"error_code" = ?');
      expect(whereClause).not.toContain('"user_agent" = ?');
      expect(whereClause).not.toContain('"payload" = ?');

      // Verify database state
      const check = await connectionManager
        .getSession(sessionId)!
        .adapter.query("SELECT * FROM system_events WHERE event_type = 'login_failed';");
      expect(check.rows.length).toBe(1);
      expect(check.rows[0].payload).toBe('{"resolved": true}');
      expect(check.rows[0].error_code).toBe(200);
    });

    it('3.2: Updates row where ALL non-updated columns are NULL', async () => {
      // Row: ('logout', NULL, NULL, NULL, NULL)
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'system_events',
        primaryKeyValues: {},
        changes: { source_ip: '10.0.0.1' },
        oldValues: {
          event_type: 'logout',
          source_ip: null,
          user_agent: null,
          payload: null,
          error_code: null,
        },
      });

      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(1);
      const [, whereClause] = res.sqlExecuted.split('WHERE ');
      expect(whereClause).toContain('"source_ip" IS NULL');
      expect(whereClause).toContain('"user_agent" IS NULL');
      expect(whereClause).toContain('"payload" IS NULL');
      expect(whereClause).toContain('"error_code" IS NULL');

      const check = await connectionManager
        .getSession(sessionId)!
        .adapter.query("SELECT source_ip FROM system_events WHERE event_type = 'logout';");
      expect(check.rows[0].source_ip).toBe('10.0.0.1');
    });

    it('3.3: Returns error safely when both primaryKeyValues and oldValues are missing or empty', async () => {
      // Calling updateTableRow without PK or oldValues returns safe error object inside try/catch
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'system_events',
        primaryKeyValues: {},
        changes: { event_type: 'corrupted' },
        oldValues: {},
      });
      expect(res.success).toBe(false);
      expect(res.error).toBe("Cannot update table 'system_events' without primary key or old values");
    });
  });

  // =========================================================================
  // CATEGORY 4: Pagination Extreme Values & Boundaries
  // =========================================================================
  describe('Category 4: Pagination Extreme Values', () => {
    it('4.1: Clamps page = 0 to page 1', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        page: 0,
        limit: 2,
      });

      expect(res.page).toBe(1);
      expect(res.rows.length).toBe(2);
      expect(res.rows[0].id).toBe(1);
    });

    it('4.2: Clamps page = -1 to page 1', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        page: -1,
        limit: 2,
      });

      expect(res.page).toBe(1);
      expect(res.rows.length).toBe(2);
      expect(res.rows[0].id).toBe(1);
    });

    it('4.3: Treats limit = 0 as Show All Rows (omits LIMIT/OFFSET)', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        limit: 0,
      });

      expect(res.limit).toBe(0);
      expect(res.page).toBe(1);
      expect(res.rows.length).toBe(res.totalRowCount);
      expect(res.rows.length).toBeGreaterThan(1);
    });

    it('4.4: Clamps limit = -5 to limit 1', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        limit: -5,
      });

      expect(res.limit).toBe(1);
      expect(res.rows.length).toBe(1);
    });

    it('4.5: Handles extreme limit = 999999 gracefully without memory crash', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        limit: 999999,
      });

      expect(res.totalRowCount).toBe(5);
      expect(res.rows.length).toBe(5);
      expect(res.limit).toBe(999999);
    });

    it('4.6: Handles offset exceeding total row count gracefully', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        offset: 100000,
        limit: 10,
      });

      expect(res.totalRowCount).toBe(5);
      expect(res.rows.length).toBe(0);
      expect(res.columns.length).toBe(6);
    });

    it('4.7: Clamps negative offset to 0', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        offset: -50,
        limit: 2,
      });

      expect(res.rows.length).toBe(2);
      expect(res.rows[0].id).toBe(1);
    });
  });

  // =========================================================================
  // CATEGORY 5: FilterBar 11 Operators & Special Characters / Unicode
  // =========================================================================
  describe('Category 5: FilterBar 11 Operators & Unicode / Special Chars', () => {
    it('5.1: Operator "=" with exact match and special characters', async () => {
      // Match user with single quote in name: Alice O'Connor
      const resQuote = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'name', operator: '=', value: "Alice O'Connor" }],
      });
      expect(resQuote.rows.length).toBe(1);
      expect(resQuote.rows[0].id).toBe(1);

      // Match user with double quote and semicolon in name: Bob "The Builder" Jones
      const resDblQuote = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'name', operator: '=', value: 'Bob "The Builder" Jones' }],
      });
      expect(resDblQuote.rows.length).toBe(1);
      expect(resDblQuote.rows[0].id).toBe(3);
    });

    it('5.2: Operator "!=" correctly excludes matches', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'status', operator: '!=', value: 'active' }],
      });
      expect(res.rows.length).toBe(3); // id 3 (inactive), 4 (pending), 5 (pending)
      expect(res.rows.every((r) => r.status !== 'active')).toBe(true);
    });

    it('5.3: Numeric operators (<, <=, >, >=)', async () => {
      const resGte = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'age', operator: '>=', value: 35 }],
      });
      expect(resGte.rows.map((r) => r.age)).toEqual([35, 40]);

      const resLt = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'age', operator: '<', value: 30 }],
      });
      expect(resLt.rows.map((r) => r.age)).toEqual([25]);

      const resLte = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'age', operator: '<=', value: 30 }],
      });
      expect(resLte.rows.map((r) => r.age)).toEqual([25, 30]);

      const resGt = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'age', operator: '>', value: 30 }],
      });
      expect(resGt.rows.map((r) => r.age)).toEqual([35, 40]);
    });

    it('5.4: Operator "LIKE", "CONTAINS", and "NOT LIKE" with substrings and wildcards', async () => {
      // Substring auto-wrapped in %
      const resLike = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'name', operator: 'LIKE', value: 'Connor' }],
      });
      expect(resLike.rows.length).toBe(1);
      expect(resLike.rows[0].name).toBe("Alice O'Connor");

      // CONTAINS operator
      const resContains = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'bio', operator: 'CONTAINS', value: 'rock' }],
      });
      expect(resContains.rows.length).toBe(1);
      expect(resContains.rows[0].id).toBe(1);

      // NOT LIKE operator: 'inactive' contains 'active', so only rows with 'pending' match NOT LIKE '%active%'
      const resNotLike = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'status', operator: 'NOT LIKE', value: 'active' }],
      });
      expect(resNotLike.rows.length).toBe(2);
      expect(resNotLike.rows.every((r) => r.status === 'pending')).toBe(true);
    });

    it('5.5: Operator "IN" with arrays and comma-delimited strings', async () => {
      // Array value
      const resArr = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'id', operator: 'IN', value: [1, 2, 4] }],
      });
      expect(resArr.rows.length).toBe(3);
      expect(resArr.rows.map((r) => r.id)).toEqual([1, 2, 4]);

      // Comma-delimited string value
      const resStr = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'id', operator: 'IN', value: '2, 3, 5' }],
      });
      expect(resStr.rows.length).toBe(3);
      expect(resStr.rows.map((r) => r.id).sort()).toEqual([2, 3, 5]);

      // Empty IN filter should be omitted gracefully without SQL syntax error
      const resEmpty = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'id', operator: 'IN', value: '' }],
      });
      expect(resEmpty.rows.length).toBe(5);
    });

    it('5.6: Operators "IS NULL" and "IS NOT NULL"', async () => {
      const resNull = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'email', operator: 'IS NULL' }],
      });
      expect(resNull.rows.length).toBe(1);
      expect(resNull.rows[0].id).toBe(5);

      const resNotNull = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'email', operator: 'IS NOT NULL' }],
      });
      expect(resNotNull.rows.length).toBe(4);
    });

    it('5.7: Unicode and Multilingual Support (Thai and Emojis)', async () => {
      // Thai language exact match
      const resThai = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'name', operator: '=', value: 'สมชาย เข็มกลัด' }],
      });
      expect(resThai.rows.length).toBe(1);
      expect(resThai.rows[0].name).toBe('สมชาย เข็มกลัด');

      // Thai language substring search
      const resThaiSearch = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        searchQuery: 'สวัสดีชาวโลก',
      });
      expect(resThaiSearch.rows.length).toBe(1);
      expect(resThaiSearch.rows[0].id).toBe(2);

      // Emoji search in bio
      const resEmojiSearch = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        searchQuery: '🎉🔥',
      });
      expect(resEmojiSearch.rows.length).toBe(1);
      expect(resEmojiSearch.rows[0].name).toBe('Diana 🚀 Prince');

      // Emoji filter in name
      const resEmojiFilter = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [{ column: 'name', operator: 'LIKE', value: '🚀' }],
      });
      expect(resEmojiFilter.rows.length).toBe(1);
      expect(resEmojiFilter.rows[0].id).toBe(4);
    });
  });

  // =========================================================================
  // CATEGORY 6: Additional Edge Cases & Stress Scenarios
  // =========================================================================
  describe('Category 6: Additional Edge Cases & Stress Scenarios', () => {
    it('6.1: deleteTableRows with empty pkList returns immediately without SQL execution', async () => {
      const res = await tableManager.deleteTableRows(sessionId, '', 'users', []);
      expect(res.success).toBe(true);
      expect(res.affectedRows).toBe(0);
      expect(res.sqlExecuted).toBe('');
    });

    it('6.2: filter with enabled: false is ignored', async () => {
      const res = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        filters: [
          { column: 'status', operator: '=', value: 'inactive', enabled: false },
        ],
      });
      expect(res.rows.length).toBe(5);
    });

    it('6.3: getTableStats on empty table returns zeroed stats gracefully', async () => {
      await connectionManager.getSession(sessionId)!.adapter.query('CREATE TABLE empty_table (id INT, note TEXT);');
      const stats = await tableManager.getTableStats(sessionId, '', 'empty_table');
      expect(stats.totalRows).toBe(0);
      expect(stats.columnStats['id']).toEqual({ nullCount: 0, nullPercentage: 0, uniqueCount: 0 });
    });

    it('6.4: searchQuery with SQL wildcard characters % and _', async () => {
      // Searching '%' literally should not crash query
      const resPercent = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        searchQuery: '%',
      });
      // In LIKE '% % %', it matches any text row
      expect(resPercent.rows.length).toBeGreaterThanOrEqual(1);

      // Searching '_' should not crash query
      const resUnderscore = await tableManager.queryTableData({
        sessionId,
        database: '',
        table: 'users',
        searchQuery: '_',
      });
      expect(resUnderscore.rows.length).toBeGreaterThanOrEqual(1);
    });

    it('6.5: deleteTableRows with empty PK object [{}] returns safe error without syntax error', async () => {
      // If pkList has empty object [{}], pkCols is []
      // Returns safe error instead of executing invalid SQL: DELETE FROM "users" WHERE ()
      const res = await tableManager.deleteTableRows(sessionId, '', 'users', [{}]);
      expect(res.success).toBe(false);
      expect(res.error).toBe('No valid primary keys provided');
    });

    it('6.6: updateTableRow on duplicate rows in table without PK updates ALL matching rows', async () => {
      // Seed duplicate rows
      const session = connectionManager.getSession(sessionId)!;
      await session.adapter.query(`
        CREATE TABLE duplicates (name TEXT, score INTEGER);
        INSERT INTO duplicates VALUES ('Sam', 100);
        INSERT INTO duplicates VALUES ('Sam', 100);
      `);

      // Attempt to update one Sam
      const res = await tableManager.updateTableRow({
        sessionId,
        database: '',
        table: 'duplicates',
        primaryKeyValues: {},
        changes: { score: 999 },
        oldValues: { name: 'Sam', score: 100 },
      });

      expect(res.success).toBe(true);
      // In SQLite, UPDATE without LIMIT updates BOTH rows!
      const check = await session.adapter.query("SELECT score FROM duplicates WHERE name = 'Sam';");
      expect(check.rows.length).toBe(2);
      expect(check.rows[0].score).toBe(999);
      expect(check.rows[1].score).toBe(999);
      console.log('Duplicate rows affected count in SQLite:', res.affectedRows);
    });
  });
});
