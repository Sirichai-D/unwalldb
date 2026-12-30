/**
 * Table Data and Schema Test Fixtures for UnwallDB Phase 2 E2E Tests
 * High-performance in-memory dataset generators and mock schema providers.
 */

import { DatabaseSync } from 'node:sqlite';
import type { SQLiteFixture } from './sqlite-fixture';
import type {
  DatabaseDialect,
  TableSchema,
  TableColumnDefinition,
  TableColumnMeta,
} from '../mocks/electron-mock';

export interface Create400kTableOptions {
  tableName?: string;
  rowCount?: number;
  dropIfExists?: boolean;
}

export interface Create400kResult {
  tableName: string;
  rowCount: number;
  durationMs: number;
}

/**
 * Creates and seeds an in-memory SQLite table with 400,000+ rows using
 * Node.js 24 native DatabaseSync, BEGIN TRANSACTION, and prepared statements.
 * Benchmark target: ~200-300ms for 400,000 rows.
 */
export async function create400kTable(
  sqliteFixture: SQLiteFixture | DatabaseSync | any,
  optionsOrName?: string | Create400kTableOptions
): Promise<Create400kResult> {
  const options: Create400kTableOptions =
    typeof optionsOrName === 'string'
      ? { tableName: optionsOrName }
      : (optionsOrName ?? {});

  const tableName = options.tableName || 'stress_test_400k';
  const rowCount = options.rowCount ?? 400_000;
  const dropIfExists = options.dropIfExists ?? true;

  // Resolve native DatabaseSync instance
  const rawDb: DatabaseSync = (sqliteFixture as any).db || sqliteFixture;

  const startTime = performance.now();

  try {
    rawDb.exec('PRAGMA synchronous = OFF;');
    rawDb.exec('PRAGMA journal_mode = MEMORY;');
  } catch {
    // Ignore if pragma unsupported in current mode
  }

  if (dropIfExists) {
    rawDb.exec(`DROP TABLE IF EXISTS "${tableName}";`);
  }

  // Create table with mixed data types: id, name, score, status, date, metadata
  rawDb.exec(`CREATE TABLE "${tableName}" (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    score REAL NOT NULL,
    status TEXT NOT NULL,
    date TEXT NOT NULL,
    metadata TEXT
  );`);

  rawDb.exec('BEGIN TRANSACTION;');
  const stmt = rawDb.prepare(
    `INSERT INTO "${tableName}" (id, name, score, status, date, metadata) VALUES (?, ?, ?, ?, ?, ?);`
  );

  const statuses = ['active', 'pending', 'inactive', 'archived'];

  for (let i = 1; i <= rowCount; i++) {
    const status = statuses[i % 4];
    const score = Math.round(((i * 1.37) % 100) * 100) / 100;
    const metadata = i % 10 === 0 ? `{"level": ${i % 5}, "verified": ${i % 2 === 0}}` : null;

    stmt.run(i, `Record_${i}`, score, status, '2026-01-01', metadata);
  }

  rawDb.exec('COMMIT;');

  const durationMs = Math.round(performance.now() - startTime);

  return {
    tableName,
    rowCount,
    durationMs,
  };
}

/**
 * Returns a complete, realistic TableSchema fixture tailored to the specified dialect.
 */
export function createMockTableSchema(
  name: string,
  dialect: DatabaseDialect = 'sqlite',
  overrides?: Partial<TableSchema>
): TableSchema {
  switch (dialect) {
    case 'mysql': {
      const defaultSchema: TableSchema = {
        database: 'testdb',
        tableName: name,
        engine: 'InnoDB',
        charset: 'utf8mb4',
        collation: 'utf8mb4_unicode_ci',
        comment: 'MySQL mock table fixture',
        columns: [
          {
            name: 'id',
            type: 'INT',
            length: 11,
            notNull: true,
            primaryKey: true,
            autoIncrement: true,
            comment: 'Primary identifier',
          },
          {
            name: 'name',
            type: 'VARCHAR',
            length: 100,
            notNull: true,
            defaultValue: null,
            primaryKey: false,
            comment: 'User display name',
          },
          {
            name: 'email',
            type: 'VARCHAR',
            length: 255,
            notNull: true,
            defaultValue: null,
            primaryKey: false,
            comment: 'Unique email address',
          },
          {
            name: 'role',
            type: 'ENUM',
            enumValues: ['admin', 'manager', 'user', 'guest'],
            notNull: true,
            defaultValue: "'user'",
            primaryKey: false,
          },
          {
            name: 'score',
            type: 'DECIMAL',
            length: 10,
            decimals: 2,
            notNull: false,
            defaultValue: '0.00',
            primaryKey: false,
          },
          {
            name: 'status',
            type: 'VARCHAR',
            length: 30,
            notNull: true,
            defaultValue: "'active'",
            primaryKey: false,
          },
          {
            name: 'created_at',
            type: 'DATETIME',
            notNull: true,
            defaultValue: 'CURRENT_TIMESTAMP',
            primaryKey: false,
          },
        ],
        indexes: [
          {
            name: 'PRIMARY',
            type: 'PRIMARY',
            columns: [{ name: 'id', order: 'ASC' }],
            method: 'BTREE',
          },
          {
            name: `idx_${name}_email`,
            type: 'UNIQUE',
            columns: [{ name: 'email', order: 'ASC' }],
            method: 'BTREE',
          },
          {
            name: `idx_${name}_role_status`,
            type: 'NORMAL',
            columns: [
              { name: 'role', order: 'ASC' },
              { name: 'status', order: 'ASC' },
            ],
            method: 'BTREE',
          },
        ],
        foreignKeys: [
          {
            name: `fk_${name}_tenant`,
            columns: ['tenant_id'],
            referencedTable: 'tenants',
            referencedColumns: ['id'],
            onDelete: 'CASCADE',
            onUpdate: 'RESTRICT',
          },
        ],
      };
      return { ...defaultSchema, ...overrides };
    }

    case 'postgres': {
      const defaultSchema: TableSchema = {
        database: 'postgres',
        tableName: name,
        comment: 'PostgreSQL mock table fixture',
        columns: [
          {
            name: 'id',
            type: 'SERIAL',
            notNull: true,
            primaryKey: true,
            autoIncrement: true,
          },
          {
            name: 'name',
            type: 'VARCHAR',
            length: 100,
            notNull: true,
            primaryKey: false,
          },
          {
            name: 'email',
            type: 'VARCHAR',
            length: 255,
            notNull: true,
            primaryKey: false,
          },
          {
            name: 'role',
            type: 'VARCHAR',
            length: 50,
            notNull: true,
            defaultValue: "'user'",
            primaryKey: false,
          },
          {
            name: 'score',
            type: 'NUMERIC',
            length: 10,
            decimals: 2,
            notNull: false,
            defaultValue: '0.00',
            primaryKey: false,
          },
          {
            name: 'metadata',
            type: 'JSONB',
            notNull: false,
            primaryKey: false,
          },
          {
            name: 'created_at',
            type: 'TIMESTAMPTZ',
            notNull: true,
            defaultValue: 'NOW()',
            primaryKey: false,
          },
        ],
        indexes: [
          {
            name: `${name}_pkey`,
            type: 'PRIMARY',
            columns: [{ name: 'id', order: 'ASC' }],
            method: 'BTREE',
          },
          {
            name: `idx_${name}_email`,
            type: 'UNIQUE',
            columns: [{ name: 'email', order: 'ASC' }],
            method: 'BTREE',
          },
          {
            name: `idx_${name}_score_partial`,
            type: 'NORMAL',
            columns: [{ name: 'score', order: 'DESC' }],
            method: 'BTREE',
            partialPredicate: 'score IS NOT NULL',
          },
        ],
        foreignKeys: [
          {
            name: `fk_${name}_tenant`,
            columns: ['tenant_id'],
            referencedTable: 'tenants',
            referencedColumns: ['id'],
            onDelete: 'CASCADE',
            onUpdate: 'NO ACTION',
          },
        ],
      };
      return { ...defaultSchema, ...overrides };
    }

    case 'mongodb': {
      const defaultSchema: TableSchema = {
        database: 'test',
        tableName: name,
        columns: [
          {
            name: '_id',
            type: 'ObjectId',
            notNull: true,
            primaryKey: true,
          },
          {
            name: 'name',
            type: 'string',
            notNull: true,
            primaryKey: false,
          },
          {
            name: 'email',
            type: 'string',
            notNull: true,
            primaryKey: false,
          },
          {
            name: 'role',
            type: 'string',
            notNull: true,
            defaultValue: "'user'",
            primaryKey: false,
          },
          {
            name: 'score',
            type: 'double',
            notNull: false,
            defaultValue: '0.0',
            primaryKey: false,
          },
          {
            name: 'created_at',
            type: 'date',
            notNull: true,
            primaryKey: false,
          },
        ],
        indexes: [
          {
            name: '_id_',
            type: 'PRIMARY',
            columns: [{ name: '_id', order: 'ASC' }],
          },
          {
            name: 'email_1',
            type: 'UNIQUE',
            columns: [{ name: 'email', order: 'ASC' }],
          },
        ],
        foreignKeys: [],
      };
      return { ...defaultSchema, ...overrides };
    }

    case 'sqlite':
    default: {
      const defaultSchema: TableSchema = {
        database: 'main',
        tableName: name,
        columns: [
          {
            name: 'id',
            type: 'INTEGER',
            notNull: true,
            primaryKey: true,
            autoIncrement: true,
          },
          {
            name: 'name',
            type: 'TEXT',
            notNull: true,
            primaryKey: false,
          },
          {
            name: 'email',
            type: 'TEXT',
            notNull: true,
            primaryKey: false,
          },
          {
            name: 'role',
            type: 'TEXT',
            notNull: true,
            defaultValue: "'user'",
            primaryKey: false,
          },
          {
            name: 'score',
            type: 'REAL',
            notNull: false,
            defaultValue: '0.0',
            primaryKey: false,
          },
          {
            name: 'tags',
            type: 'TEXT',
            notNull: false,
            primaryKey: false,
          },
          {
            name: 'created_at',
            type: 'TEXT',
            notNull: true,
            defaultValue: "datetime('now')",
            primaryKey: false,
          },
        ],
        indexes: [
          {
            name: `sqlite_autoindex_${name}_1`,
            type: 'PRIMARY',
            columns: [{ name: 'id', order: 'ASC' }],
          },
          {
            name: `idx_${name}_email`,
            type: 'UNIQUE',
            columns: [{ name: 'email', order: 'ASC' }],
          },
          {
            name: `idx_${name}_role`,
            type: 'NORMAL',
            columns: [{ name: 'role', order: 'ASC' }],
          },
        ],
        foreignKeys: [
          {
            name: `fk_${name}_parent`,
            columns: ['parent_id'],
            referencedTable: 'parents',
            referencedColumns: ['id'],
            onDelete: 'SET NULL',
            onUpdate: 'CASCADE',
          },
        ],
      };
      return { ...defaultSchema, ...overrides };
    }
  }
}

/**
 * Generates an array of mock row records with realistic values.
 */
export function generateMockRows(count: number, startId = 1): Record<string, any>[] {
  const rows: Record<string, any>[] = [];
  const statuses = ['active', 'pending', 'inactive', 'archived'];
  const roles = ['admin', 'manager', 'user', 'guest'];

  for (let i = 0; i < count; i++) {
    const id = startId + i;
    rows.push({
      id,
      name: `User ${id}`,
      email: `user${id}@unwalldb.dev`,
      role: roles[id % roles.length],
      status: statuses[id % statuses.length],
      score: Math.round(((id * 1.73) % 100) * 100) / 100,
      metadata: id % 5 === 0 ? JSON.stringify({ level: id % 10, beta: true }) : null,
      created_at: `2026-01-${String((id % 28) + 1).padStart(2, '0')} 12:00:00`,
    });
  }

  return rows;
}

/**
 * Converts TableColumnDefinition array to TableColumnMeta array for TableQueryResult.
 */
export function createMockTableColumnMeta(columns?: TableColumnDefinition[]): TableColumnMeta[] {
  if (columns && columns.length > 0) {
    return columns.map((c) => ({
      name: c.name,
      type: c.type,
      nullable: !c.notNull,
      isPrimaryKey: !!c.primaryKey,
      defaultValue: c.defaultValue ?? undefined,
    }));
  }

  return [
    { name: 'id', type: 'INTEGER', isPrimaryKey: true, nullable: false },
    { name: 'name', type: 'TEXT', isPrimaryKey: false, nullable: false },
    { name: 'email', type: 'TEXT', isPrimaryKey: false, nullable: false },
    { name: 'role', type: 'TEXT', isPrimaryKey: false, nullable: false, defaultValue: "'user'" },
    { name: 'score', type: 'REAL', isPrimaryKey: false, nullable: true, defaultValue: 0.0 },
    { name: 'status', type: 'TEXT', isPrimaryKey: false, nullable: false, defaultValue: "'active'" },
    { name: 'created_at', type: 'TEXT', isPrimaryKey: false, nullable: false },
  ];
}

/**
 * Creates and seeds a standard sample table in SQLite for quick E2E tests.
 */
export async function createSampleTableWithData(
  sqliteFixture: SQLiteFixture | DatabaseSync | any,
  tableName = 'sample_users',
  rowCount = 100
): Promise<{ tableName: string; rowCount: number }> {
  const rawDb: DatabaseSync = (sqliteFixture as any).db || sqliteFixture;

  rawDb.exec(`DROP TABLE IF EXISTS "${tableName}";`);
  rawDb.exec(`CREATE TABLE "${tableName}" (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL,
    score REAL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`);

  rawDb.exec('BEGIN TRANSACTION;');
  const stmt = rawDb.prepare(
    `INSERT INTO "${tableName}" (id, name, email, role, score, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?);`
  );

  const rows = generateMockRows(rowCount);
  for (const row of rows) {
    stmt.run(row.id, row.name, row.email, row.role, row.score, row.status, row.created_at);
  }
  rawDb.exec('COMMIT;');

  return { tableName, rowCount };
}

/**
 * Creates a table with a composite primary key for composite PK testing.
 */
export async function createCompositePkTable(
  sqliteFixture: SQLiteFixture | DatabaseSync | any,
  tableName = 'tenant_members'
): Promise<void> {
  const rawDb: DatabaseSync = (sqliteFixture as any).db || sqliteFixture;

  rawDb.exec(`DROP TABLE IF EXISTS "${tableName}";`);
  rawDb.exec(`CREATE TABLE "${tableName}" (
    tenant_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, user_id)
  );`);

  rawDb.exec('BEGIN TRANSACTION;');
  const stmt = rawDb.prepare(
    `INSERT INTO "${tableName}" (tenant_id, user_id, role, joined_at) VALUES (?, ?, ?, ?);`
  );

  for (let t = 1; t <= 5; t++) {
    for (let u = 1; u <= 10; u++) {
      stmt.run(t, u, u === 1 ? 'owner' : 'member', '2026-01-01');
    }
  }
  rawDb.exec('COMMIT;');
}

/**
 * Creates a table with JSON strings and Well-Known Text (WKT) geometries
 * for Inspector Drawer testing (Features 49 & 50).
 */
export async function createSpatialAndJsonTable(
  sqliteFixture: SQLiteFixture | DatabaseSync | any,
  tableName = 'geo_places'
): Promise<void> {
  const rawDb: DatabaseSync = (sqliteFixture as any).db || sqliteFixture;

  rawDb.exec(`DROP TABLE IF EXISTS "${tableName}";`);
  rawDb.exec(`CREATE TABLE "${tableName}" (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    geom_wkt TEXT,
    config_json TEXT,
    notes TEXT
  );`);

  rawDb.exec('BEGIN TRANSACTION;');
  const stmt = rawDb.prepare(
    `INSERT INTO "${tableName}" (id, name, geom_wkt, config_json, notes) VALUES (?, ?, ?, ?, ?);`
  );

  stmt.run(
    1,
    'Bangkok City Center',
    'POINT(100.5018 13.7563)',
    '{"country": "TH", "timezone": "Asia/Bangkok", "active": true, "details": {"population": 10539000}}',
    'Capital city of Thailand'
  );

  stmt.run(
    2,
    'Chao Phraya River Segment',
    'LINESTRING(100.4900 13.7500, 100.5000 13.7600, 100.5100 13.7700)',
    '{"type": "river", "length_km": 372}',
    'Major waterway in Thailand'
  );

  stmt.run(
    3,
    'Lumpini Park Boundary',
    'POLYGON((100.5370 13.7310, 100.5430 13.7310, 100.5430 13.7270, 100.5370 13.7270, 100.5370 13.7310))',
    '{"type": "park", "facilities": ["running_track", "lake", "library"]}',
    'Public park in central Bangkok'
  );

  stmt.run(
    4,
    'Malformed Test Case',
    'POLYGON((0 0, 1 1))', // Intentionally incomplete polygon
    '{"unterminated_json: ', // Intentionally malformed JSON
    'A row with malformed payloads to test parser resilience'
  );

  rawDb.exec('COMMIT;');
}
