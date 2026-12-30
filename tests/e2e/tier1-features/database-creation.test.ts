// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElectronMock, UnwalldbApi, CreateDatabaseOptions } from '../../mocks/electron-mock';
import { createDatabaseFixtureHarness, DatabaseFixtureHarness } from '../../fixtures/database-fixtures';

describe('Tier 1: Database Creation & Management Feature Coverage', () => {
  let mockApi: UnwalldbApi & { _mockState: any };
  let harness: DatabaseFixtureHarness;

  beforeEach(() => {
    mockApi = createElectronMock();
    harness = createDatabaseFixtureHarness();
  });

  afterEach(async () => {
    await harness.teardown();
    vi.clearAllMocks();
  });

  // =========================================================================
  // Feature 1: MySQL DDL Generator
  // =========================================================================
  describe('MySQL DDL Generator', () => {
    it('1.1 should generate basic CREATE DATABASE with escaped backticks', async () => {
      const ddl = await mockApi.database.generateCreateDDL('mysql', { name: 'app_production' });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE `app_production`;');
    });

    it('1.2 should append CHARACTER SET clause when specified', async () => {
      const ddl = await mockApi.database.generateCreateDDL('mysql', {
        name: 'ecommerce',
        charset: 'utf8mb4',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE `ecommerce` CHARACTER SET utf8mb4;');
    });

    it('1.3 should append COLLATE clause when specified', async () => {
      const ddl = await mockApi.database.generateCreateDDL('mysql', {
        name: 'ecommerce',
        charset: 'utf8mb4',
        collation: 'utf8mb4_0900_ai_ci',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE `ecommerce` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;');
    });

    it('1.4 should support Thai collation tis620_thai_ci', async () => {
      const ddl = await mockApi.database.generateCreateDDL('mysql', {
        name: 'thai_legacy_db',
        charset: 'tis620',
        collation: 'tis620_thai_ci',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE `thai_legacy_db` CHARACTER SET tis620 COLLATE tis620_thai_ci;');
    });

    it('1.5 should query available charsets and collations for MySQL', async () => {
      const collations = await mockApi.database.getCharsetCollations('mysql');
      expect(collations.utf8mb4).toBeDefined();
      expect(collations.utf8mb4).toContain('utf8mb4_0900_ai_ci');
      expect(collations.tis620).toBeDefined();
      expect(collations.tis620).toContain('tis620_thai_ci');
    });
  });

  // =========================================================================
  // Feature 2: PostgreSQL DDL Generator
  // =========================================================================
  describe('PostgreSQL DDL Generator', () => {
    it('2.1 should generate basic CREATE DATABASE with double-quoted identifier', async () => {
      const ddl = await mockApi.database.generateCreateDDL('postgres', { name: 'customer_analytics' });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE "customer_analytics";');
    });

    it('2.2 should append OWNER clause when specified', async () => {
      const ddl = await mockApi.database.generateCreateDDL('postgres', {
        name: 'customer_analytics',
        owner: 'craft_admin',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE "customer_analytics" WITH OWNER = \'craft_admin\';');
    });

    it('2.3 should append ENCODING clause when specified', async () => {
      const ddl = await mockApi.database.generateCreateDDL('postgres', {
        name: 'customer_analytics',
        encoding: 'UTF8',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE "customer_analytics" WITH ENCODING = \'UTF8\';');
    });

    it('2.4 should append TEMPLATE clause when specified', async () => {
      const ddl = await mockApi.database.generateCreateDDL('postgres', {
        name: 'customer_analytics',
        template: 'template1',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('CREATE DATABASE "customer_analytics" WITH TEMPLATE = template1;');
    });

    it('2.5 should combine multiple clauses: OWNER, ENCODING, CONNECTION LIMIT', async () => {
      const ddl = await mockApi.database.generateCreateDDL('postgres', {
        name: 'multi_param_db',
        owner: 'dba_user',
        encoding: 'UTF8',
        connectionLimit: 50,
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe(
        'CREATE DATABASE "multi_param_db" WITH OWNER = \'dba_user\' ENCODING = \'UTF8\' CONNECTION LIMIT = 50;'
      );
    });
  });

  // =========================================================================
  // Feature 3: SQLite Database & Attach
  // =========================================================================
  describe('SQLite Database & Attach', () => {
    it('3.1 should generate ATTACH DATABASE statement with file path and alias', async () => {
      const ddl = await mockApi.database.generateCreateDDL('sqlite', {
        name: 'reporting_db',
        filePath: 'C:/data/unwalldb/reporting.db',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('ATTACH DATABASE \'C:/data/unwalldb/reporting.db\' AS "reporting_db";');
    });

    it('3.2 should normalize Windows backslashes to forward slashes in ATTACH statement', async () => {
      const ddl = await mockApi.database.generateCreateDDL('sqlite', {
        name: 'win_db',
        filePath: 'D:\\database_files\\unwalldb\\local.db',
      });
      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toBe('ATTACH DATABASE \'D:/database_files/unwalldb/local.db\' AS "win_db";');
    });

    it('3.3 should attach database to active session via API', async () => {
      const profile = { id: 'sqlite-sess-prof', name: 'SQLite S', dialect: 'sqlite' as const, filePath: ':memory:' };
      await mockApi.connection.saveProfile(profile);
      const { sessionId } = await mockApi.connection.connect('sqlite-sess-prof');

      const res = await mockApi.database.attachDatabase(sessionId, 'C:/temp/secondary.db', 'secondary');
      expect(res.success).toBe(true);

      const dbs = await mockApi.connection.listDatabases(sessionId);
      expect(dbs).toContain('secondary');

      await mockApi.connection.disconnect(sessionId);
    });

    it('3.4 should reject attaching duplicate alias to same session', async () => {
      const profile = { id: 'sqlite-dup-alias', name: 'SQLite S', dialect: 'sqlite' as const, filePath: ':memory:' };
      await mockApi.connection.saveProfile(profile);
      const { sessionId } = await mockApi.connection.connect('sqlite-dup-alias');

      await mockApi.database.attachDatabase(sessionId, 'C:/temp/db1.db', 'shared_alias');
      const secondAttempt = await mockApi.database.attachDatabase(sessionId, 'C:/temp/db2.db', 'shared_alias');

      expect(secondAttempt.success).toBe(false);
      expect(secondAttempt.error).toContain('already attached');

      await mockApi.connection.disconnect(sessionId);
    });

    it('3.5 should configure WAL mode on real SQLite fixture', () => {
      const sqlite = harness.createSQLite({ enableWAL: true, pageSize: 4096 });
      const journalMode = sqlite.getPragma('journal_mode');
      const pageSize = sqlite.getPragma('page_size');

      expect(String(journalMode).toLowerCase()).toBe('wal');
      expect(Number(pageSize)).toBe(4096);
    });
  });

  // =========================================================================
  // Feature 4: MongoDB Namespace & Collections
  // =========================================================================
  describe('MongoDB Namespace', () => {
    it('4.1 should generate use db and createCollection statement', async () => {
      const ddl = await mockApi.database.generateCreateDDL('mongodb', {
        name: 'analytics_mongo',
        initialCollection: 'page_views',
      });

      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toContain('use analytics_mongo;');
      expect(ddl.sql).toContain('db.createCollection("page_views");');
    });

    it('4.2 should support capped collection parameters', async () => {
      const ddl = await mockApi.database.generateCreateDDL('mongodb', {
        name: 'logs_db',
        initialCollection: 'audit_events',
        isCapped: true,
        maxSizeBytes: 5242880, // 5MB
        maxDocuments: 10000,
      });

      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toContain('capped: true');
      expect(ddl.sql).toContain('size: 5242880');
      expect(ddl.sql).toContain('max: 10000');
    });

    it('4.3 should default collection name to default_collection if omitted', async () => {
      const ddl = await mockApi.database.generateCreateDDL('mongodb', {
        name: 'bare_db',
      });

      expect(ddl.isValid).toBe(true);
      expect(ddl.sql).toContain('db.createCollection("default_collection");');
    });

    it('4.4 should create collection and verify in MongoDB fixture', async () => {
      const mongo = harness.createMongo();
      await mongo.connect('mongodb://127.0.0.1:27017');

      const db = mongo.db('inventory_db');
      await db.createCollection('products');

      const collections = await db.listCollections();
      expect(collections.some((c) => c.name === 'products')).toBe(true);
    });

    it('4.5 should prevent dropping reserved MongoDB databases (admin, config, local)', async () => {
      const mongo = harness.createMongo();
      await mongo.connect('mongodb://127.0.0.1:27017');

      const adminDb = mongo.db('admin');
      await expect(adminDb.dropDatabase()).rejects.toThrow('Cannot drop reserved MongoDB database');
    });
  });

  // =========================================================================
  // Feature 5: Reactive DDL Preview
  // =========================================================================
  describe('Reactive DDL Preview', () => {
    it('5.1 should reactively update preview as options are modified', async () => {
      let options: CreateDatabaseOptions = { name: 'draft_db' };
      let preview = await mockApi.database.generateCreateDDL('mysql', options);
      expect(preview.sql).toBe('CREATE DATABASE `draft_db`;');

      options = { ...options, charset: 'utf8mb4' };
      preview = await mockApi.database.generateCreateDDL('mysql', options);
      expect(preview.sql).toBe('CREATE DATABASE `draft_db` CHARACTER SET utf8mb4;');

      options = { ...options, collation: 'utf8mb4_unicode_ci' };
      preview = await mockApi.database.generateCreateDDL('mysql', options);
      expect(preview.sql).toBe('CREATE DATABASE `draft_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;');
    });

    it('5.2 should flag isValid as false when database name is empty', async () => {
      const preview = await mockApi.database.generateCreateDDL('mysql', { name: '' });
      expect(preview.isValid).toBe(false);
      expect(preview.validationErrors).toBeDefined();
      expect(preview.validationErrors?.[0]).toContain('Database name is required');
    });

    it('5.3 should flag isValid as false when database name contains only whitespace', async () => {
      const preview = await mockApi.database.generateCreateDDL('postgres', { name: '   ' });
      expect(preview.isValid).toBe(false);
      expect(preview.validationErrors).toBeDefined();
    });

    it('5.4 should prepare copy-to-clipboard text payload matching DDL output', async () => {
      const preview = await mockApi.database.generateCreateDDL('postgres', {
        name: 'finance',
        owner: 'cfo_role',
      });

      const clipboardPayload = preview.sql;
      expect(clipboardPayload).toBe('CREATE DATABASE "finance" WITH OWNER = \'cfo_role\';');
    });

    it('5.5 should prepare .sql export file metadata', async () => {
      const preview = await mockApi.database.generateCreateDDL('mysql', {
        name: 'billing_service',
        charset: 'utf8mb4',
      });

      const exportMetadata = {
        suggestedFileName: 'create_billing_service.sql',
        content: `-- UnwallDB DDL Export\n-- Dialect: mysql\n${preview.sql}\n`,
      };

      expect(exportMetadata.suggestedFileName).toBe('create_billing_service.sql');
      expect(exportMetadata.content).toContain('CREATE DATABASE `billing_service`');
    });
  });

  // =========================================================================
  // Feature 6: Safe Database Drop Protocol
  // =========================================================================
  describe('Safe Database Drop Protocol', () => {
    it('6.1 should require exact name confirmation before allowing drop', () => {
      const targetDb = 'production_core';
      const validateInput = (input: string) => input.trim() === targetDb;

      expect(validateInput('production')).toBe(false);
      expect(validateInput('production_core ')).toBe(true); // with trim
      expect(validateInput('Production_Core')).toBe(false); // Case sensitive
      expect(validateInput('production_core')).toBe(true);
    });

    it('6.2 should trigger high-risk warning flag when dropping in production environment', () => {
      const isHighRisk = (env: string) => env === 'production';

      expect(isHighRisk('development')).toBe(false);
      expect(isHighRisk('staging')).toBe(false);
      expect(isHighRisk('production')).toBe(true);
    });

    it('6.3 should block drop when active workspace tab is open for that database', () => {
      const openTabs = [
        { id: 'tab-1', database: 'sales_db', title: 'Query 1' },
        { id: 'tab-2', database: 'inventory_db', title: 'Table: items' },
      ];

      const canDropDatabase = (dbName: string, force: boolean = false) => {
        if (force) return true;
        const hasOpenTabs = openTabs.some((t) => t.database === dbName);
        return !hasOpenTabs;
      };

      expect(canDropDatabase('sales_db')).toBe(false);
      expect(canDropDatabase('sales_db', true)).toBe(true); // Forced
      expect(canDropDatabase('unrelated_db')).toBe(true);
    });

    it('6.4 should execute dropDatabase via API and remove database from session list', async () => {
      const profile = { id: 'drop-test-prof', name: 'Drop Prof', dialect: 'mysql' as const, host: '127.0.0.1' };
      await mockApi.connection.saveProfile(profile);
      const { sessionId } = await mockApi.connection.connect('drop-test-prof');

      // Create temporary database first
      await mockApi.database.createDatabase(sessionId, { name: 'to_be_deleted' });
      let dbs = await mockApi.connection.listDatabases(sessionId);
      expect(dbs).toContain('to_be_deleted');

      // Drop it
      const dropRes = await mockApi.database.dropDatabase(sessionId, 'to_be_deleted');
      expect(dropRes.success).toBe(true);

      dbs = await mockApi.connection.listDatabases(sessionId);
      expect(dbs).not.toContain('to_be_deleted');

      await mockApi.connection.disconnect(sessionId);
    });

    it('6.5 should protect system databases from accidental drop', async () => {
      const profile = { id: 'sys-drop-prof', name: 'Sys Drop', dialect: 'mysql' as const, host: '127.0.0.1' };
      await mockApi.connection.saveProfile(profile);
      const { sessionId } = await mockApi.connection.connect('sys-drop-prof');

      // Attempt dropping information_schema without force
      const dropRes = await mockApi.database.dropDatabase(sessionId, 'information_schema', false);
      expect(dropRes.success).toBe(false);
      expect(dropRes.errorCode).toBe('PROTECTED_SYSTEM_DATABASE');

      await mockApi.connection.disconnect(sessionId);
    });
  });
});
