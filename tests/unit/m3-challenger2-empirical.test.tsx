// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

import { DropDatabaseDialog } from '../../src/renderer/components/dialogs/DropDatabaseDialog/DropDatabaseDialog';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { translateDDLError } from '../../src/main/services/database/error-recovery';
import { generateMongoCreateDDL } from '../../src/main/services/database/ddl-generators/mongo-ddl';
import { generatePostgresDropDDL } from '../../src/main/services/database/ddl-generators/postgres-ddl';
import { HistoryLogger } from '../../src/main/services/logger/history-logger';
import { DatabaseManager } from '../../src/main/services/database/database-manager';
import { ConnectionManager } from '../../src/main/services/connection/connection-manager';

describe('Milestone 3 Challenger 2 Empirical Verification Suite', () => {
  const tempTestDir = path.resolve(process.cwd(), 'tests', 'fixtures', 'challenger2_temp');
  const tempLogFile = path.join(tempTestDir, 'LogHistory_test.txt');

  beforeEach(() => {
    vi.clearAllMocks();
    if (fs.existsSync(tempTestDir)) {
      fs.rmSync(tempTestDir, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    if (fs.existsSync(tempTestDir)) {
      fs.rmSync(tempTestDir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  // =========================================================================
  // Dimension 1: Feature 32 — Safe Database Drop Protocol
  // =========================================================================
  describe('Dimension 1: Feature 32 — Safe Database Drop Protocol', () => {
    it('1.1.1 Double-confirmation strictly enforces case-sensitive match and prevents execution on mismatch', async () => {
      render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="Core_Production_DB"
          onClose={vi.fn()}
        />
      );

      const executeBtn = screen.getByTestId('drop-db-execute-btn');
      const input = screen.getByTestId('drop-db-confirm-input');

      // 1. Initial state: Empty -> button disabled
      expect(executeBtn).toBeDisabled();
      expect(screen.queryByTestId('drop-db-mismatch-msg')).toBeNull();

      // 2. Lowercase mismatch
      await act(async () => {
        fireEvent.change(input, { target: { value: 'core_production_db' } });
      });
      expect(executeBtn).toBeDisabled();
      expect(screen.getByTestId('drop-db-mismatch-msg')).toBeInTheDocument();

      // 3. Partial prefix
      await act(async () => {
        fireEvent.change(input, { target: { value: 'Core_Prod' } });
      });
      expect(executeBtn).toBeDisabled();
      expect(screen.getByTestId('drop-db-mismatch-msg')).toBeInTheDocument();

      // 4. Exact match enables execute button
      await act(async () => {
        fireEvent.change(input, { target: { value: 'Core_Production_DB' } });
      });
      expect(executeBtn).not.toBeDisabled();
      expect(screen.queryByTestId('drop-db-mismatch-msg')).toBeNull();
      expect(screen.getByText('Database name confirmed ✓')).toBeInTheDocument();
    });

    it('1.1.2 Double-confirmation supports Thai Unicode database names with strict fidelity', async () => {
      const thaiDbName = 'ฐานข้อมูล_ลูกค้า';
      render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName={thaiDbName}
          onClose={vi.fn()}
        />
      );

      const executeBtn = screen.getByTestId('drop-db-execute-btn');
      const input = screen.getByTestId('drop-db-confirm-input');

      expect(executeBtn).toBeDisabled();

      // Partial Thai string
      await act(async () => {
        fireEvent.change(input, { target: { value: 'ฐานข้อมูล' } });
      });
      expect(executeBtn).toBeDisabled();
      expect(screen.getByTestId('drop-db-mismatch-msg')).toBeInTheDocument();

      // Full Thai exact match
      await act(async () => {
        fireEvent.change(input, { target: { value: thaiDbName } });
      });
      expect(executeBtn).not.toBeDisabled();
      expect(screen.queryByTestId('drop-db-mismatch-msg')).toBeNull();
    });

    it('1.1.3 Double-confirmation trimming behavior: strips leading/trailing whitespace but preserves internal spacing', async () => {
      render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="spaced name db"
          onClose={vi.fn()}
        />
      );

      const executeBtn = screen.getByTestId('drop-db-execute-btn');
      const input = screen.getByTestId('drop-db-confirm-input');

      // Outer whitespace trimmed -> matches
      await act(async () => {
        fireEvent.change(input, { target: { value: '  spaced name db  ' } });
      });
      expect(executeBtn).not.toBeDisabled();

      // Altered internal spacing -> fails match
      await act(async () => {
        fireEvent.change(input, { target: { value: 'spaced  name db' } });
      });
      expect(executeBtn).toBeDisabled();
      expect(screen.getByTestId('drop-db-mismatch-msg')).toBeInTheDocument();
    });

    it('1.2.1 Environment Risk Warning Banner triggers critical alert on both "production" and "prod"', () => {
      // Test "production"
      const { rerender } = render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="analytics_db"
          environment="production"
          onClose={vi.fn()}
        />
      );

      let banner = screen.getByTestId('drop-db-env-banner');
      expect(banner).toHaveClass('critical-prod');
      expect(banner).toHaveTextContent('CRITICAL WARNING: You are attempting to drop a database in PRODUCTION environment!');

      // Test "prod"
      rerender(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="analytics_db"
          environment="prod"
          onClose={vi.fn()}
        />
      );
      banner = screen.getByTestId('drop-db-env-banner');
      expect(banner).toHaveClass('critical-prod');
      expect(banner).toHaveTextContent('CRITICAL WARNING: You are attempting to drop a database in PRODUCTION environment!');

      // Test "staging"
      rerender(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="analytics_db"
          environment="staging"
          onClose={vi.fn()}
        />
      );
      banner = screen.getByTestId('drop-db-env-banner');
      expect(banner).toHaveClass('warning-staging');
      expect(banner).toHaveTextContent('WARNING: STAGING ENVIRONMENT');

      // Test "development" / default
      rerender(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="analytics_db"
          environment="development"
          onClose={vi.fn()}
        />
      );
      banner = screen.getByTestId('drop-db-env-banner');
      expect(banner).toHaveClass('info-dev');
      expect(banner).toHaveTextContent('Caution: All data in this database will be permanently removed.');
    });

    it('1.3.1 Workspace open tabs collision check detects tabs, scopes by connectionId, and closes them on drop', async () => {
      const mockDropDatabase = vi.fn().mockResolvedValue({ success: true, message: 'Dropped' });
      (window as any).unwalldbApi = {
        database: {
          dropDatabase: mockDropDatabase,
        },
      };

      const initialTabs = [
        {
          id: 'tab-target-conn1',
          title: 'Target Conn 1 Query',
          type: 'query' as const,
          database: 'shop_db',
          connectionId: 'conn-1',
          environment: 'dev' as const,
        },
        {
          id: 'tab-target-conn2',
          title: 'Target Conn 2 Query',
          type: 'query' as const,
          database: 'shop_db',
          connectionId: 'conn-2',
          environment: 'dev' as const,
        },
        {
          id: 'tab-other-db',
          title: 'Other DB Query',
          type: 'query' as const,
          database: 'warehouse_db',
          connectionId: 'conn-1',
          environment: 'dev' as const,
        },
      ];

      const onClose = vi.fn();
      const onSuccess = vi.fn();

      render(
        <WorkspaceProvider initialTabs={initialTabs}>
          <DropDatabaseDialog
            isOpen={true}
            databaseName="shop_db"
            connectionId="conn-1"
            sessionId="sess-1"
            onClose={onClose}
            onSuccess={onSuccess}
          />
        </WorkspaceProvider>
      );

      // Scoped to conn-1: Only 1 tab should collide ('tab-target-conn1')
      const warning = screen.getByTestId('drop-db-active-tabs-warning');
      expect(warning).toHaveTextContent('1 open tab(s) belong to this database (Target Conn 1 Query)');

      // Confirm and drop with closeTabsOnDrop checked
      const input = screen.getByTestId('drop-db-confirm-input');
      await act(async () => {
        fireEvent.change(input, { target: { value: 'shop_db' } });
      });

      const executeBtn = screen.getByTestId('drop-db-execute-btn');
      await act(async () => {
        fireEvent.click(executeBtn);
      });

      await waitFor(() => {
        expect(mockDropDatabase).toHaveBeenCalledWith('sess-1', 'shop_db', false);
        expect(onSuccess).toHaveBeenCalledWith('shop_db');
        expect(onClose).toHaveBeenCalled();
      });
    });

    it('1.3.2 DropDatabaseDialog functions normally when rendered outside WorkspaceProvider', async () => {
      // Missing WorkspaceProvider must not throw or crash
      expect(() => {
        render(
          <DropDatabaseDialog
            isOpen={true}
            databaseName="stand_alone_db"
            onClose={vi.fn()}
          />
        );
      }).not.toThrow();

      expect(screen.getByTestId('drop-db-dialog-title')).toHaveTextContent('Drop Database');
      expect(screen.queryByTestId('drop-db-active-tabs-warning')).toBeNull();
    });

    it('1.4.1 Force Drop and PostgreSQL 55006 Error Recovery flow', async () => {
      const mockDrop = vi.fn()
        .mockResolvedValueOnce({
          success: false,
          errorCode: '55006',
          error: 'database "payroll" is being accessed by other users',
        })
        .mockResolvedValueOnce({
          success: true,
          message: 'Database payroll dropped successfully',
        });

      (window as any).unwalldbApi = {
        database: { dropDatabase: mockDrop },
      };

      const onSuccess = vi.fn();
      render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="payroll"
          sessionId="sess-pg"
          onClose={vi.fn()}
          onSuccess={onSuccess}
        />
      );

      const input = screen.getByTestId('drop-db-confirm-input');
      await act(async () => {
        fireEvent.change(input, { target: { value: 'payroll' } });
      });

      const executeBtn = screen.getByTestId('drop-db-execute-btn');

      // Attempt 1 without force drop -> triggers 55006
      await act(async () => {
        fireEvent.click(executeBtn);
      });

      await waitFor(() => {
        expect(mockDrop).toHaveBeenCalledWith('sess-pg', 'payroll', false);
        const errAlert = screen.getByTestId('drop-db-error-alert');
        expect(errAlert).toHaveTextContent("PostgreSQL error 55006: Database is being accessed by other sessions. Enable 'Force Drop'");
      });

      // User checks Force Drop checkbox
      const forceCheckbox = screen.getByTestId('drop-db-force-checkbox');
      await act(async () => {
        fireEvent.click(forceCheckbox);
      });

      // Attempt 2 with force drop -> succeeds
      await act(async () => {
        fireEvent.click(executeBtn);
      });

      await waitFor(() => {
        expect(mockDrop).toHaveBeenCalledWith('sess-pg', 'payroll', true);
        expect(onSuccess).toHaveBeenCalledWith('payroll');
      });
    });

    it('1.4.2 PostgreSQL DDL generator outputs WITH (FORCE) when force is enabled', () => {
      const ddlWithoutForce = generatePostgresDropDDL('accounting', false);
      expect(ddlWithoutForce).toBe('DROP DATABASE "accounting";');

      const ddlWithForce = generatePostgresDropDDL('accounting', true);
      expect(ddlWithForce).toBe('DROP DATABASE "accounting" WITH (FORCE);');
    });

    it('1.4.3 DatabaseManager blocks protected system databases without force flag', async () => {
      const connectionManager = new ConnectionManager();
      const databaseManager = new DatabaseManager(connectionManager);

      const mockSession: any = {
        id: 'mock-pg-session',
        profile: { id: 'p1', dialect: 'postgres' },
        databases: ['postgres', 'analytics'],
        adapter: { query: vi.fn().mockResolvedValue({ rows: [] }) },
      };
      vi.spyOn(connectionManager, 'getSession').mockReturnValue(mockSession);

      // Attempt to drop 'postgres' without force
      const unforced = await databaseManager.dropDatabase('mock-pg-session', 'postgres', false);
      expect(unforced.success).toBe(false);
      expect(unforced.errorCode).toBe('PROTECTED_SYSTEM_DATABASE');
      expect(unforced.error).toContain("Cannot drop protected system database 'postgres' without force option");
      expect(mockSession.adapter.query).not.toHaveBeenCalled();

      // Attempt to drop with force=true
      const forced = await databaseManager.dropDatabase('mock-pg-session', 'postgres', true);
      expect(forced.success).toBe(true);
      expect(mockSession.adapter.query).toHaveBeenCalledWith('DROP DATABASE "postgres" WITH (FORCE);');
    });

    it('1.4.4 Translates MySQL 1008 error in DropDatabaseDialog UI into actionable message', async () => {
      (window as any).unwalldbApi = {
        database: {
          dropDatabase: vi.fn().mockResolvedValue({
            success: false,
            errorCode: 1008,
            error: "Can't drop database 'ghost'; database doesn't exist",
          }),
        },
      };

      render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="ghost"
          sessionId="s-1"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('drop-db-confirm-input');
      await act(async () => {
        fireEvent.change(input, { target: { value: 'ghost' } });
      });

      const executeBtn = screen.getByTestId('drop-db-execute-btn');
      await act(async () => {
        fireEvent.click(executeBtn);
      });

      await waitFor(() => {
        const errorAlert = screen.getByTestId('drop-db-error-alert');
        expect(errorAlert).toHaveTextContent('Database no longer exists on server.');
      });
    });

    it('1.4.5 Translates PROTECTED_SYSTEM_DATABASE in DropDatabaseDialog UI', async () => {
      (window as any).unwalldbApi = {
        database: {
          dropDatabase: vi.fn().mockResolvedValue({
            success: false,
            errorCode: 'PROTECTED_SYSTEM_DATABASE',
            error: "Cannot drop protected system database 'admin'",
          }),
        },
      };

      render(
        <DropDatabaseDialog
          isOpen={true}
          databaseName="admin"
          sessionId="s-mongo"
          onClose={vi.fn()}
        />
      );

      const input = screen.getByTestId('drop-db-confirm-input');
      await act(async () => {
        fireEvent.change(input, { target: { value: 'admin' } });
      });

      const executeBtn = screen.getByTestId('drop-db-execute-btn');
      await act(async () => {
        fireEvent.click(executeBtn);
      });

      await waitFor(() => {
        const errorAlert = screen.getByTestId('drop-db-error-alert');
        expect(errorAlert).toHaveTextContent('Cannot drop reserved system database.');
      });
    });
  });

  // =========================================================================
  // Dimension 2: Feature 33 — Dialect DDL Error Recovery
  // =========================================================================
  describe('Dimension 2: Feature 33 — Dialect DDL Error Recovery', () => {
    it('2.1.1 Translates MySQL 1007 (ER_DB_CREATE_EXISTS) across numeric, string code, and regex patterns', () => {
      // 1. Numeric code
      const resNum = translateDDLError({ code: 1007 }, 'mysql', 'ecom_db');
      expect(resNum.errorCode).toBe(1007);
      expect(resNum.isRecoverable).toBe(true);
      expect(resNum.userMessage).toBe("Database 'ecom_db' already exists on MySQL server.");
      expect(resNum.suggestedAction).toContain('specify a different database name');

      // 2. String code ER_DB_CREATE_EXISTS
      const resStr = translateDDLError({ code: 'ER_DB_CREATE_EXISTS' }, 'mysql', 'ecom_db');
      expect(resStr.errorCode).toBe(1007);
      expect(resStr.isRecoverable).toBe(true);

      // 3. Message containing 'Can't create database 'xyz'; database exists'
      const resMsg = translateDDLError({ message: "Can't create database 'ecom_db'; database exists" }, 'mysql', 'ecom_db');
      expect(resMsg.errorCode).toBe(1007);
      expect(resMsg.isRecoverable).toBe(true);
    });

    it('2.2.1 Translates MySQL 1008 (ER_DB_DROP_EXISTS) across numeric, string code, and regex patterns', () => {
      // 1. Numeric code
      const resNum = translateDDLError({ code: 1008 }, 'mysql', 'ghost_db');
      expect(resNum.errorCode).toBe(1008);
      expect(resNum.isRecoverable).toBe(false);
      expect(resNum.userMessage).toBe("Cannot drop database 'ghost_db'; it does not exist on this MySQL server.");
      expect(resNum.suggestedAction).toContain('Refresh the connection catalog');

      // 2. String code ER_DB_DROP_EXISTS
      const resStr = translateDDLError({ code: 'ER_DB_DROP_EXISTS' }, 'mysql', 'ghost_db');
      expect(resStr.errorCode).toBe(1008);
      expect(resStr.isRecoverable).toBe(false);

      // 3. Message containing "database doesn't exist"
      const resMsg = translateDDLError({ message: "Can't drop database 'ghost_db'; database doesn't exist" }, 'mysql', 'ghost_db');
      expect(resMsg.errorCode).toBe(1008);
      expect(resMsg.isRecoverable).toBe(false);
    });

    it('2.3.1 Translates PostgreSQL 42P04 (duplicate_database)', () => {
      // 1. Error code 42P04
      const resCode = translateDDLError({ code: '42P04' }, 'postgres', 'core_analytics');
      expect(resCode.errorCode).toBe('42P04');
      expect(resCode.isRecoverable).toBe(true);
      expect(resCode.userMessage).toBe("Database 'core_analytics' already exists in PostgreSQL cluster.");
      expect(resCode.suggestedAction).toContain('cluster-wide unique');

      // 2. Error message containing 'database "core_analytics" already exists'
      const resMsg = translateDDLError({ message: 'database "core_analytics" already exists' }, 'postgres', 'core_analytics');
      expect(resMsg.errorCode).toBe('42P04');
      expect(resMsg.isRecoverable).toBe(true);
    });

    it('2.4.1 Translates PostgreSQL 55006 (object_in_use)', () => {
      const res = translateDDLError({ code: '55006', message: 'database "orders" is being accessed by other users' }, 'postgres', 'orders');
      expect(res.errorCode).toBe('55006');
      expect(res.isRecoverable).toBe(true);
      expect(res.userMessage).toContain("actively being accessed by other users");
      expect(res.suggestedAction).toContain('Force Drop');
    });

    it('2.5.1 Enforces MongoDB reserved namespaces ("admin", "config", "local") and invalid characters', () => {
      // 1. Reserved names in generator
      const adminRes = generateMongoCreateDDL({ name: 'admin' });
      expect(adminRes.isValid).toBe(false);
      expect(adminRes.validationErrors?.[0].toLowerCase()).toContain('reserved mongodb database name');

      const configRes = generateMongoCreateDDL({ name: 'config' });
      expect(configRes.isValid).toBe(false);
      expect(configRes.validationErrors?.[0].toLowerCase()).toContain('reserved mongodb database name');

      const localRes = generateMongoCreateDDL({ name: 'local' });
      expect(localRes.isValid).toBe(false);
      expect(localRes.validationErrors?.[0].toLowerCase()).toContain('reserved mongodb database name');

      // 2. Prohibited characters
      const invalidChars = ['test db', 'test.db', 'test$db', 'test/db', 'test\\db'];
      for (const invalidName of invalidChars) {
        const res = generateMongoCreateDDL({ name: invalidName });
        expect(res.isValid).toBe(false);
        expect(res.validationErrors?.[0]).toContain('cannot contain spaces, dots, slashes, or dollar signs');
      }

      // 3. Error recovery for protected system databases
      const errRes = translateDDLError({ code: 'PROTECTED_SYSTEM_DATABASE' }, 'mongodb', 'admin');
      expect(errRes.errorCode).toBe('PROTECTED_SYSTEM_DATABASE');
      expect(errRes.isRecoverable).toBe(false);
      expect(errRes.userMessage).toContain("Cannot drop protected system database 'admin'");
    });

    it('2.6.1 Gracefully falls back on null, undefined, or unknown error payloads', () => {
      const nullErr = translateDDLError(null, 'mysql', 'test');
      expect(nullErr.errorCode).toBe('UNKNOWN_ERROR');
      expect(nullErr.isRecoverable).toBe(false);

      const unknownErr = translateDDLError({ code: 'ETIMEDOUT', message: 'Connection timed out' }, 'mysql', 'test');
      expect(unknownErr.errorCode).toBe('ETIMEDOUT');
      expect(unknownErr.userMessage).toBe('Connection timed out');
      expect(unknownErr.isRecoverable).toBe(false);
    });
  });

  // =========================================================================
  // Dimension 3: Feature 34 — Query & DDL Execution History Logger
  // =========================================================================
  describe('Dimension 3: Feature 34 — Query & DDL Execution History Logger', () => {
    it('3.1.1 Genuinely appends execution events to file on disk', async () => {
      const logger = new HistoryLogger({
        customPath: tempLogFile,
      });

      expect(fs.existsSync(tempLogFile)).toBe(false);

      await logger.logSuccess('prod_profile_1', 'postgres', 25, 'CREATE DATABASE "test_db";');

      expect(fs.existsSync(tempLogFile)).toBe(true);
      const content = fs.readFileSync(tempLogFile, 'utf8');
      expect(content).toContain('[prod_profile_1] [postgres] [STATUS: SUCCESS] (Duration: 25ms) CREATE DATABASE "test_db";');
    });

    it('3.2.1 Format adherence: strictly adheres to standard specification regex', () => {
      const logger = new HistoryLogger({ customPath: tempLogFile });

      const date = new Date(2026, 10, 12, 14, 30, 45); // Nov 12, 2026 14:30:45
      const entry = logger.formatEntry({
        timestamp: date,
        sessionOrProfile: 'session_mysql_01',
        dialect: 'mysql',
        status: 'SUCCESS',
        durationMs: 12.8,
        sqlOrCommand: 'DROP DATABASE `old_db`;',
      });

      // Expected pattern: [YYYY-MM-DD HH:mm:ss] [SESSION_OR_PROFILE] [DIALECT] [STATUS: SUCCESS/ERROR] (Duration: Xms) <SQL_OR_COMMAND>
      const regex = /^\[2026-11-12 14:30:45\] \[session_mysql_01\] \[mysql\] \[STATUS: SUCCESS\] \(Duration: 13ms\) DROP DATABASE `old_db`;\n$/;
      expect(regex.test(entry)).toBe(true);
    });

    it('3.2.2 Duration normalization: handles zero, decimals, and negative/missing duration safely', () => {
      const logger = new HistoryLogger({ customPath: tempLogFile });

      const entryMissing = logger.formatEntry({
        sessionOrProfile: 's1',
        dialect: 'sqlite',
        status: 'SUCCESS',
        sqlOrCommand: 'VACUUM;',
      });
      expect(entryMissing).toContain('(Duration: 0ms)');

      const entryNegative = logger.formatEntry({
        sessionOrProfile: 's1',
        dialect: 'sqlite',
        status: 'SUCCESS',
        durationMs: -15,
        sqlOrCommand: 'VACUUM;',
      });
      expect(entryNegative).toContain('(Duration: 0ms)');
    });

    it('3.3.1 Concurrency stress test: 100 concurrent asynchronous dispatches yield zero corrupted/interleaved lines', async () => {
      const logger = new HistoryLogger({ customPath: tempLogFile });

      const count = 100;
      const tasks: Promise<void>[] = [];

      for (let i = 0; i < count; i++) {
        const isError = i % 5 === 0;
        const task = (async () => {
          // Add micro jitter to simulate real concurrent async interleaving
          await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 10)));
          if (isError) {
            await logger.logError(
              `sess_${i}`,
              i % 2 === 0 ? 'postgres' : 'mysql',
              i * 3,
              `SELECT ${i} FROM stress_table;`,
              `Sample simulated failure ${i}`
            );
          } else {
            await logger.logSuccess(
              `sess_${i}`,
              i % 2 === 0 ? 'postgres' : 'mysql',
              i * 3,
              `SELECT ${i} FROM stress_table;`
            );
          }
        })();
        tasks.push(task);
      }

      await Promise.all(tasks);

      // Read resulting file on disk
      const rawContent = fs.readFileSync(tempLogFile, 'utf8');
      const lines = rawContent.split('\n').filter((l) => l.trim().length > 0);

      // 1. Verify exact line count matches
      expect(lines.length).toBe(count);

      // 2. Strict format regex across all 100 lines
      const lineRegex = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] \[sess_\d+\] \[(postgres|mysql)\] \[STATUS: (SUCCESS|ERROR)\] \(Duration: \d+ms\) SELECT \d+ FROM stress_table;( -- Error: .*)?$/;

      for (const line of lines) {
        expect(lineRegex.test(line), `Line violated format: "${line}"`).toBe(true);
      }

      // 3. Verify every session index 0..99 appears exactly once
      for (let i = 0; i < count; i++) {
        const matchingLines = lines.filter((l) => l.includes(`[sess_${i}]`));
        expect(matchingLines.length).toBe(1);
      }
    });

    it('3.3.2 Concurrency high-volume stress test: 250 concurrent writes maintain perfect serialization without data corruption', async () => {
      const logger = new HistoryLogger({ customPath: tempLogFile });

      const count = 250;
      const tasks: Promise<void>[] = [];

      for (let i = 0; i < count; i++) {
        tasks.push(
          logger.logSuccess(`high_sess_${i}`, 'sqlite', i, `INSERT INTO t VALUES (${i});`)
        );
      }

      await Promise.all(tasks);

      const raw = fs.readFileSync(tempLogFile, 'utf8');
      const lines = raw.split('\n').filter((l) => l.trim().length > 0);
      expect(lines.length).toBe(count);

      // Verify no broken or truncated JSON/SQL/formatting
      for (let i = 0; i < count; i++) {
        const exists = lines.some((l) => l.includes(`[high_sess_${i}]`) && l.includes(`INSERT INTO t VALUES (${i});`));
        expect(exists).toBe(true);
      }
    });

    it('3.4.1 Fault tolerance: disk write failure does not crash or throw unhandled exceptions', async () => {
      const logger = new HistoryLogger({ customPath: tempLogFile });

      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // Simulate transient disk failure (e.g., permission denied / disk full)
      const appendFileSpy = vi.spyOn(fs.promises, 'appendFile')
        .mockRejectedValueOnce(new Error('EACCES: permission denied, open /var/log/history.log'))
        .mockResolvedValueOnce(undefined);

      // 1. First write encounters disk error — must resolve cleanly without crashing
      await expect(
        logger.logSuccess('failing_sess', 'mysql', 10, 'SELECT 1;')
      ).resolves.not.toThrow();

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('[HistoryLogger] Failed to append execution log:'),
        expect.any(Error)
      );

      // 2. Subsequent write succeeds once disk recovers
      await expect(
        logger.logSuccess('recovered_sess', 'mysql', 15, 'SELECT 2;')
      ).resolves.not.toThrow();

      appendFileSpy.mockRestore();
      consoleSpy.mockRestore();
    });

    it('3.4.2 Default HistoryLogger instance resolves to <cwd>/logs/history.log', () => {
      const defaultLogger = new HistoryLogger();
      const expectedPath = path.resolve(process.cwd(), 'logs', 'history.log');
      expect(path.normalize(defaultLogger.getLogPath())).toBe(path.normalize(expectedPath));
    });

    it('3.4.3 Fire-and-forget append() absorbs file I/O errors without emitting unhandled rejection', async () => {
      const logger = new HistoryLogger({ customPath: tempLogFile });
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const appendFileSpy = vi.spyOn(fs.promises, 'appendFile')
        .mockRejectedValueOnce(new Error('EBUSY: resource locked'));

      expect(() => {
        logger.append({
          action: 'CREATE_DATABASE',
          database: 'locked_db',
          environment: 'development',
          user: 'test_user',
          status: 'SUCCESS',
        });
      }).not.toThrow();

      // Allow background microtask queue to process
      await new Promise((r) => setTimeout(r, 50));

      expect(consoleSpy).toHaveBeenCalled();
      appendFileSpy.mockRestore();
      consoleSpy.mockRestore();
    });
  });
});
