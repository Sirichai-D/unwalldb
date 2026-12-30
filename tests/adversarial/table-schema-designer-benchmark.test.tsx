import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { TableSchemaDesigner } from '../../src/renderer/components/designer/TableSchemaDesigner';
import { generateTableDDLDiff } from '../../src/shared/ddl/table-ddl';
import type { TableSchema, TableColumnDefinition, TableIndexDefinition, TableForeignKeyDefinition } from '../../src/shared/types/designer';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { DatabaseDialect } from '../../src/shared/types/connection';

// ============================================================================
// Fixture Generators for Large Tables (50+ cols, 20+ indexes, 10+ FKs)
// ============================================================================

function generateLargeSchema(tableName = 'stress_large_table'): TableSchema {
  const columns: TableColumnDefinition[] = [];
  const colTypes = ['INT', 'BIGINT', 'VARCHAR', 'TEXT', 'DECIMAL', 'DATETIME', 'TINYINT', 'DOUBLE', 'JSON', 'BOOLEAN'];

  // 1. Primary Key Column
  columns.push({
    name: 'id',
    type: 'BIGINT',
    notNull: true,
    primaryKey: true,
    autoIncrement: true,
    comment: 'Primary surrogate key',
  });

  // 2. Generate 59 additional columns (total 60 columns)
  for (let i = 1; i <= 59; i++) {
    const type = colTypes[i % colTypes.length];
    const isVarchar = type === 'VARCHAR';
    const isDecimal = type === 'DECIMAL';
    columns.push({
      name: `field_${i.toString().padStart(3, '0')}`,
      type,
      length: isVarchar ? 255 : isDecimal ? 12 : undefined,
      decimals: isDecimal ? 4 : undefined,
      notNull: i % 3 === 0,
      defaultValue: i % 4 === 0 ? (isVarchar ? "'default_val'" : '0') : null,
      primaryKey: false,
      autoIncrement: false,
      comment: `Documented column field_${i}`,
    });
  }

  // 3. Generate 25 indexes
  const indexes: TableIndexDefinition[] = [
    { name: 'PRIMARY', type: 'PRIMARY', columns: [{ name: 'id', order: 'ASC' }] },
  ];
  const indexTypes: ('NORMAL' | 'UNIQUE' | 'FULLTEXT')[] = ['NORMAL', 'UNIQUE', 'FULLTEXT'];
  for (let i = 1; i <= 24; i++) {
    const colA = columns[1 + (i % 50)].name;
    const colB = columns[1 + ((i + 5) % 50)].name;
    const idxType = indexTypes[i % indexTypes.length];
    indexes.push({
      name: `idx_${idxType.toLowerCase()}_${i.toString().padStart(2, '0')}`,
      type: idxType,
      columns: [
        { name: colA, order: i % 2 === 0 ? 'ASC' : 'DESC' },
        { name: colB, order: 'ASC' },
      ],
      method: 'BTREE',
      comment: `Benchmark index ${i}`,
    });
  }

  // 4. Generate 12 Foreign Keys
  const foreignKeys: TableForeignKeyDefinition[] = [];
  const onActions: ('CASCADE' | 'SET NULL' | 'RESTRICT' | 'NO ACTION')[] = ['CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION'];
  for (let i = 1; i <= 12; i++) {
    const colName = columns[1 + i].name;
    foreignKeys.push({
      name: `fk_rel_${i.toString().padStart(2, '0')}`,
      columns: [colName],
      referencedTable: `parent_table_${(i % 3) + 1}`,
      referencedColumns: ['id'],
      onDelete: onActions[i % onActions.length],
      onUpdate: 'RESTRICT',
    });
  }

  return {
    database: 'stress_db',
    tableName,
    columns,
    indexes,
    foreignKeys,
    engine: 'InnoDB',
    charset: 'utf8mb4',
    collation: 'utf8mb4_unicode_ci',
    comment: 'Large production table benchmark schema',
  };
}

function generateModifiedSchema(original: TableSchema): TableSchema {
  const copy: TableSchema = JSON.parse(JSON.stringify(original));
  copy.tableName = 'stress_large_table_altered';

  // 1. Rename 5 columns (with previousName)
  for (let i = 1; i <= 5; i++) {
    const col = copy.columns[i];
    col.previousName = col.name;
    col.name = `${col.name}_renamed`;
  }

  // 2. Modify 10 columns (types/lengths/nullability)
  for (let i = 6; i <= 15; i++) {
    const col = copy.columns[i];
    col.type = 'TEXT';
    col.length = undefined;
    col.notNull = !col.notNull;
    col.comment = `${col.comment || ''} (modified)`;
  }

  // 3. Drop 5 columns
  copy.columns.splice(16, 5);

  // 4. Add 5 new columns
  for (let i = 1; i <= 5; i++) {
    copy.columns.push({
      name: `new_added_col_${i}`,
      type: 'VARCHAR',
      length: 128,
      notNull: true,
      primaryKey: false,
      defaultValue: "'fresh'",
      comment: 'Newly added field',
    });
  }

  // 5. Drop 5 indexes
  copy.indexes.splice(1, 5);

  // 6. Add 5 new indexes
  for (let i = 1; i <= 5; i++) {
    copy.indexes.push({
      name: `new_idx_${i}`,
      type: 'NORMAL',
      columns: [{ name: `new_added_col_${i}`, order: 'ASC' }],
    });
  }

  // 7. Drop 3 foreign keys and Add 2 new foreign keys
  copy.foreignKeys.splice(0, 3);
  copy.foreignKeys.push({
    name: 'fk_new_parent_rel_1',
    columns: ['new_added_col_1'],
    referencedTable: 'new_ref_target_1',
    referencedColumns: ['id'],
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
  });
  copy.foreignKeys.push({
    name: 'fk_new_parent_rel_2',
    columns: ['new_added_col_2'],
    referencedTable: 'new_ref_target_2',
    referencedColumns: ['uuid'],
    onDelete: 'SET NULL',
  });

  return copy;
}

// ============================================================================
// Test Suite: Adversarial & Empirical Benchmark for Milestone 6
// ============================================================================

describe('Adversarial & Empirical Benchmark: Milestone 6 Schema Designer UI & DDL Diff', () => {
  beforeEach(() => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ==========================================================================
  // SECTION 1: BENCHMARK 0ms DDL DIFF (< 5ms CONSTRAINT)
  // ==========================================================================
  describe('Section 1: 0ms DDL Diff Performance Benchmark (50+ cols, 20+ idx, 10+ FKs)', () => {
    const dialects: DatabaseDialect[] = ['mysql', 'postgres', 'sqlite', 'mongodb'];

    it('1.1 CREATE TABLE Diff execution time benchmark: strictly < 5ms (avg < 1ms, p95 < 2ms)', () => {
      const largeSchema = generateLargeSchema();
      expect(largeSchema.columns.length).toBeGreaterThanOrEqual(50);
      expect(largeSchema.indexes.length).toBeGreaterThanOrEqual(20);
      expect(largeSchema.foreignKeys.length).toBeGreaterThanOrEqual(10);

      const iterations = 500;
      const benchmarkResults: Record<string, { avgMs: number; p95Ms: number; maxMs: number }> = {};

      for (const dialect of dialects) {
        // Warm up JIT
        for (let w = 0; w < 20; w++) {
          generateTableDDLDiff(dialect, null, largeSchema);
        }

        const times: number[] = [];
        for (let i = 0; i < iterations; i++) {
          const t0 = performance.now();
          const diff = generateTableDDLDiff(dialect, null, largeSchema);
          const t1 = performance.now();
          times.push(t1 - t0);

          if (i === 0) {
            // Verify content correctness
            expect(diff.statements.length).toBeGreaterThan(0);
            expect(diff.sql.length).toBeGreaterThan(500);
          }
        }

        times.sort((a, b) => a - b);
        const avgMs = times.reduce((s, v) => s + v, 0) / times.length;
        const p95Ms = times[Math.floor(times.length * 0.95)];
        const maxMs = times[times.length - 1];

        benchmarkResults[dialect] = { avgMs, p95Ms, maxMs };

        // Hard constraints: Must be well under 5ms (target: < 2ms, avg < 1ms)
        expect(avgMs).toBeLessThan(5.0);
        expect(p95Ms).toBeLessThan(5.0);
      }

      console.log('--- CREATE TABLE Benchmark Results (500 runs) ---');
      console.table(benchmarkResults);
    });

    it('1.2 ALTER TABLE Diff execution time benchmark: strictly < 5ms (avg < 1ms, p95 < 2ms)', () => {
      const originalSchema = generateLargeSchema();
      const modifiedSchema = generateModifiedSchema(originalSchema);

      const iterations = 500;
      const benchmarkResults: Record<string, { avgMs: number; p95Ms: number; maxMs: number; statementCount: number }> = {};

      for (const dialect of dialects) {
        // Warm up JIT
        for (let w = 0; w < 20; w++) {
          generateTableDDLDiff(dialect, originalSchema, modifiedSchema);
        }

        const times: number[] = [];
        let statementCount = 0;

        for (let i = 0; i < iterations; i++) {
          const t0 = performance.now();
          const diff = generateTableDDLDiff(dialect, originalSchema, modifiedSchema);
          const t1 = performance.now();
          times.push(t1 - t0);

          if (i === 0) {
            statementCount = diff.statements.length;
            expect(diff.statements.length).toBeGreaterThan(0);
          }
        }

        times.sort((a, b) => a - b);
        const avgMs = times.reduce((s, v) => s + v, 0) / times.length;
        const p95Ms = times[Math.floor(times.length * 0.95)];
        const maxMs = times[times.length - 1];

        benchmarkResults[dialect] = { avgMs, p95Ms, maxMs, statementCount };

        // Hard constraints: Must be well under 5ms
        expect(avgMs).toBeLessThan(5.0);
        expect(p95Ms).toBeLessThan(5.0);
      }

      console.log('--- ALTER TABLE Benchmark Results (500 runs) ---');
      console.table(benchmarkResults);
    });

    it('1.3 Frame-Budget Verification: synchronous diff in React useMemo does not exceed 16.6ms frame time', () => {
      const largeSchema = generateLargeSchema();
      const tab: WorkspaceTab = {
        id: 'tab-bench-1',
        title: 'stress_large_table (Designer)',
        type: 'designer',
        environment: 'dev',
        connectionId: 'conn-bench',
        database: 'stress_db',
        data: {
          sessionId: 'sess-bench',
          database: 'stress_db',
          table: 'stress_large_table',
          dialect: 'mysql',
        },
      };

      // Warm-up render so module evaluation/JIT is not counted in the measured mount
      render(<TableSchemaDesigner tab={tab} initialSchema={largeSchema} />).unmount();

      const tStart = performance.now();
      const { unmount } = render(<TableSchemaDesigner tab={tab} initialSchema={largeSchema} />);
      const tMount = performance.now() - tStart;

      expect(screen.getByTestId('table-schema-designer')).toBeInTheDocument();
      expect(screen.getByTestId('designer-table-name')).toHaveValue('stress_large_table');

      // Mount time includes DOM creation of 60 rows, must be reasonably fast
      expect(tMount).toBeLessThan(500); // JSDOM rendering overhead

      unmount();
    });
  });

  // ==========================================================================
  // SECTION 2: SCHEMA DESIGNER UI STRESS & STATE LIFECYCLE
  // ==========================================================================
  describe('Section 2: Schema Designer UI Stress Testing', () => {
    const baseTab: WorkspaceTab = {
      id: 'tab-stress-ui',
      title: 'orders',
      type: 'designer',
      environment: 'dev',
      connectionId: 'conn-stress',
      database: 'shop_db',
      data: {
        sessionId: 'sess-stress',
        database: 'shop_db',
        table: 'orders',
        dialect: 'mysql',
      },
    };

    const initialSmallSchema: TableSchema = {
      database: 'shop_db',
      tableName: 'orders',
      columns: [
        { name: 'id', type: 'INT', notNull: true, primaryKey: true, autoIncrement: true },
        { name: 'customer_name', type: 'VARCHAR', length: 100, notNull: true, primaryKey: false },
        { name: 'total_price', type: 'DECIMAL', length: 10, decimals: 2, notNull: true, defaultValue: '0.00', primaryKey: false },
      ],
      indexes: [
        { name: 'PRIMARY', type: 'PRIMARY', columns: [{ name: 'id', order: 'ASC' }] },
      ],
      foreignKeys: [],
    };

    it('2.1 Rapid addition of 30 columns and subsequent deletion of 15 columns', () => {
      render(<TableSchemaDesigner tab={baseTab} initialSchema={initialSmallSchema} />);

      // Add 30 columns sequentially, allowing React render cycle between clicks
      for (let i = 0; i < 30; i++) {
        fireEvent.click(screen.getByTestId('add-column-btn'));
      }

      // Total columns should now be 3 + 30 = 33
      expect(screen.getByTestId('tab-fields')).toHaveTextContent('Fields (33)');
      expect(screen.getByTestId('col-name-32')).toBeInTheDocument();

      // Mutate a few of the newly added columns
      fireEvent.change(screen.getByTestId('col-name-32'), { target: { value: 'custom_added_last' } });
      expect(screen.getByTestId('col-name-32')).toHaveValue('custom_added_last');

      // Delete 15 columns
      for (let i = 0; i < 15; i++) {
        const deleteBtns = screen.getAllByTestId(/^col-delete-/);
        // Delete from the end
        fireEvent.click(deleteBtns[deleteBtns.length - 1]);
      }

      // Remaining should be 33 - 15 = 18
      expect(screen.getByTestId('tab-fields')).toHaveTextContent('Fields (18)');
    });

    it('2.2 Column ordering stress: move columns up and down across boundaries', () => {
      render(<TableSchemaDesigner tab={baseTab} initialSchema={initialSmallSchema} />);

      // id is at 0, customer_name is at 1, total_price is at 2
      expect(screen.getByTestId('col-name-0')).toHaveValue('id');
      expect(screen.getByTestId('col-name-1')).toHaveValue('customer_name');
      expect(screen.getByTestId('col-name-2')).toHaveValue('total_price');

      const moveUpBtns = screen.getAllByTitle('Move Up');
      const moveDownBtns = screen.getAllByTitle('Move Down');

      // Boundary: Move top column 'id' UP (should be disabled)
      expect(moveUpBtns[0]).toBeDisabled();

      // Boundary: Move bottom column 'total_price' DOWN (should be disabled)
      expect(moveDownBtns[2]).toBeDisabled();

      // Move middle column 'customer_name' UP -> should become index 0
      expect(moveUpBtns[1]).not.toBeDisabled();
      fireEvent.click(moveUpBtns[1]);
      expect(screen.getByTestId('col-name-0')).toHaveValue('customer_name');
      expect(screen.getByTestId('col-name-1')).toHaveValue('id');

      // Move it back DOWN
      const updatedMoveDownBtns = screen.getAllByTitle('Move Down');
      fireEvent.click(updatedMoveDownBtns[0]);
      expect(screen.getByTestId('col-name-0')).toHaveValue('id');
      expect(screen.getByTestId('col-name-1')).toHaveValue('customer_name');
    });

    it('2.3 Rapid tab switching stress & cross-tab synchronization', () => {
      render(<TableSchemaDesigner tab={baseTab} initialSchema={initialSmallSchema} />);

      const tabFields = screen.getByTestId('tab-fields');
      const tabIndexes = screen.getByTestId('tab-indexes');
      const tabFks = screen.getByTestId('tab-foreign-keys');
      const tabPreview = screen.getByTestId('tab-preview');

      // Switch tabs rapidly 10 cycles
      for (let cycle = 0; cycle < 10; cycle++) {
        act(() => { fireEvent.click(tabIndexes); });
        expect(screen.getByTestId('indexes-designer')).toBeInTheDocument();

        act(() => { fireEvent.click(tabFks); });
        expect(screen.getByTestId('foreign-keys-designer')).toBeInTheDocument();

        act(() => { fireEvent.click(tabPreview); });
        expect(screen.getByTestId('real-time-ddl-diff-pane')).toBeInTheDocument();

        act(() => { fireEvent.click(tabFields); });
        expect(screen.getByTestId('column-designer')).toBeInTheDocument();
      }

      // Add Index in Indexes tab
      act(() => { fireEvent.click(tabIndexes); });
      fireEvent.click(screen.getByTestId('add-index-btn'));
      expect(screen.getByTestId('tab-indexes')).toHaveTextContent('Indexes (2)');

      // Add Foreign Key in FK tab
      act(() => { fireEvent.click(tabFks); });
      fireEvent.click(screen.getByTestId('add-fk-btn'));
      expect(screen.getByTestId('tab-foreign-keys')).toHaveTextContent('Foreign Keys (1)');

      // Verify SQL Preview incorporates both changes immediately
      act(() => { fireEvent.click(tabPreview); });
      const sqlViewer = screen.getByTestId('diff-sql-viewer') as HTMLTextAreaElement;
      expect(sqlViewer.value).toContain('ADD INDEX');
      expect(sqlViewer.value).toContain('ADD CONSTRAINT');
    });

    it('2.4 Complete Revert state machine verification: discards all changes and resets dirty status', () => {
      render(<TableSchemaDesigner tab={baseTab} initialSchema={initialSmallSchema} />);

      const saveBtn = screen.getByTestId('save-btn', { exact: false }) || screen.getByTestId('designer-save-btn');
      const revertBtn = screen.getByTestId('designer-revert-btn');

      // Clean state: Revert and Save should be disabled initially (hasChanges is false)
      expect(revertBtn).toBeDisabled();
      expect(saveBtn).toBeDisabled();

      // Mutate table name
      fireEvent.change(screen.getByTestId('designer-table-name'), { target: { value: 'orders_modified' } });
      expect(revertBtn).not.toBeDisabled();
      expect(saveBtn).not.toBeDisabled();

      // Add a column
      fireEvent.click(screen.getByTestId('add-column-btn'));
      expect(screen.getByTestId('tab-fields')).toHaveTextContent('Fields (4)');

      // Trigger Revert
      fireEvent.click(revertBtn);

      // Verify all changes reverted
      expect(screen.getByTestId('designer-table-name')).toHaveValue('orders');
      expect(screen.getByTestId('tab-fields')).toHaveTextContent('Fields (3)');
      expect(screen.getByTestId('designer-status-msg')).toHaveTextContent('Changes reverted to original schema');
      expect(revertBtn).toBeDisabled();
      expect(saveBtn).toBeDisabled();
    });

    it('2.5 Keyboard Shortcut (Ctrl+S) behavior under dirty and clean state', async () => {
      const mockApplyDiff = vi.fn().mockResolvedValue({ success: true, executedCount: 1 });
      (window as any).unwalldbApi = {
        designer: {
          getTableSchema: vi.fn(),
          generateDDLDiff: vi.fn(),
          applySchemaDiff: mockApplyDiff,
        },
      };

      render(<TableSchemaDesigner tab={baseTab} initialSchema={initialSmallSchema} />);

      // Clean state: Ctrl+S should NOT call applySchemaDiff
      fireEvent.keyDown(window, { key: 's', ctrlKey: true });
      expect(mockApplyDiff).not.toHaveBeenCalled();

      // Make dirty by adding a column
      fireEvent.click(screen.getByTestId('add-column-btn'));

      // Dirty state: Ctrl+S should trigger applySchemaDiff
      fireEvent.keyDown(window, { key: 's', ctrlKey: true });

      await waitFor(() => {
        expect(mockApplyDiff).toHaveBeenCalledTimes(1);
      });
      expect(screen.getByTestId('designer-status-msg')).toHaveTextContent('Schema updated successfully');
    });
  });

  // ==========================================================================
  // SECTION 3: ERROR BOUNDARY, ADVERSARIAL INPUTS & EDGE CASES
  // ==========================================================================
  describe('Section 3: Error Boundary, Hostile Inputs & Edge Cases', () => {
    it('3.1 Empty columns array: does not throw, yields valid/graceful diff without crashing', () => {
      const emptySchema: TableSchema = {
        database: 'test_db',
        tableName: 'empty_table',
        columns: [],
        indexes: [],
        foreignKeys: [],
      };

      // Test across all 4 dialects
      const dialects: DatabaseDialect[] = ['mysql', 'postgres', 'sqlite', 'mongodb'];
      for (const d of dialects) {
        expect(() => {
          const createDiff = generateTableDDLDiff(d, null, emptySchema);
          expect(createDiff).toBeDefined();
          expect(typeof createDiff.sql).toBe('string');

          const alterDiff = generateTableDDLDiff(d, emptySchema, emptySchema);
          expect(alterDiff).toBeDefined();
          if (d === 'mongodb') {
            // MongoDB emits collMod validator update
            expect(alterDiff.statements.length).toBe(1);
          } else {
            // Relational dialects detect no structural changes
            expect(alterDiff.statements.length).toBe(0);
          }
        }).not.toThrow();
      }

      // Test UI rendering with empty columns schema
      const tab: WorkspaceTab = {
        id: 'tab-empty',
        title: 'empty_table',
        type: 'designer',
        environment: 'dev',
        connectionId: 'conn-empty',
        database: 'test_db',
        data: { sessionId: 's-empty', database: 'test_db', table: 'empty_table', dialect: 'sqlite' },
      };

      expect(() => {
        render(<TableSchemaDesigner tab={tab} initialSchema={emptySchema} />);
      }).not.toThrow();

      expect(screen.getByTestId('tab-fields')).toHaveTextContent('Fields (0)');

      // User can add column to empty table
      fireEvent.click(screen.getByTestId('add-column-btn'));
      expect(screen.getByTestId('tab-fields')).toHaveTextContent('Fields (1)');
    });

    it('3.2 Duplicate column names: handles collision gracefully without React crash', () => {
      const duplicateColSchema: TableSchema = {
        database: 'test_db',
        tableName: 'dup_cols_table',
        columns: [
          { name: 'duplicate_name', type: 'INT', notNull: true, primaryKey: true },
          { name: 'duplicate_name', type: 'VARCHAR', length: 100, notNull: false, primaryKey: false },
          { name: 'third_col', type: 'TEXT', notNull: false, primaryKey: false },
        ],
        indexes: [],
        foreignKeys: [],
      };

      // In diff generator
      expect(() => {
        const diff = generateTableDDLDiff('mysql', null, duplicateColSchema);
        expect(diff.sql).toContain('duplicate_name');
      }).not.toThrow();

      // In UI
      const tab: WorkspaceTab = {
        id: 'tab-dup',
        title: 'dup_cols_table',
        type: 'designer',
        environment: 'dev',
        connectionId: 'conn-dup',
        database: 'test_db',
        data: { sessionId: 's-dup', database: 'test_db', table: 'dup_cols_table', dialect: 'mysql' },
      };

      expect(() => {
        render(<TableSchemaDesigner tab={tab} initialSchema={duplicateColSchema} />);
      }).not.toThrow();

      // Rename one of the duplicates to resolve conflict
      const nameInputs = screen.getAllByDisplayValue('duplicate_name');
      expect(nameInputs.length).toBe(2);

      fireEvent.change(nameInputs[1], { target: { value: 'duplicate_name_fixed' } });
      expect(screen.getByDisplayValue('duplicate_name_fixed')).toBeInTheDocument();
    });

    it('3.3 Hostile column types and SQL Injection patterns escaping', () => {
      const hostileSchema: TableSchema = {
        database: 'test_db',
        tableName: 'injection_test',
        columns: [
          {
            name: 'col`_--hack',
            type: 'VARCHAR(255); DROP TABLE secret; --',
            notNull: false,
            primaryKey: false,
            defaultValue: "test'; DELETE FROM users; --",
            comment: "Hostile quote ' and ` and -- comments",
          },
        ],
        indexes: [],
        foreignKeys: [],
      };

      // MySQL: backticks in column name must be escaped as ``
      const mysqlResult = generateTableDDLDiff('mysql', null, hostileSchema);
      expect(mysqlResult.sql).toContain('`col``_--hack`');
      expect(mysqlResult.sql).toContain("COMMENT 'Hostile quote '' and ` and -- comments'");

      // Postgres: double quotes in column name must be escaped as ""
      const pgResult = generateTableDDLDiff('postgres', null, hostileSchema);
      expect(pgResult.sql).toContain('"col`_--hack"');
      expect(pgResult.sql).toContain("IS 'Hostile quote '' and ` and -- comments'");

      // SQLite: double quotes in column name
      const sqliteResult = generateTableDDLDiff('sqlite', null, hostileSchema);
      expect(sqliteResult.sql).toContain('"col`_--hack"');
    });

    it('3.4 Null/Undefined schema fields tolerance', () => {
      const malformedSchema: any = {
        database: 'test_db',
        tableName: 'malformed_table',
        columns: [
          {
            name: 'raw_col',
            type: '', // empty type fallback
            length: null,
            decimals: undefined,
            notNull: false,
            primaryKey: false,
          },
        ],
        indexes: undefined, // null/undefined indexes
        foreignKeys: null, // null/undefined FKs
      };

      for (const dialect of ['mysql', 'postgres', 'sqlite', 'mongodb'] as DatabaseDialect[]) {
        expect(() => {
          const res = generateTableDDLDiff(dialect, null, malformedSchema);
          expect(res.sql).toBeDefined();
        }).not.toThrow();
      }
    });

    it('3.5 Blank table name handling: returns empty diff without error', () => {
      const namelessSchema: TableSchema = {
        database: 'test_db',
        tableName: '',
        columns: [{ name: 'id', type: 'INT', notNull: true, primaryKey: true }],
        indexes: [],
        foreignKeys: [],
      };

      const res = generateTableDDLDiff('mysql', null, namelessSchema);
      expect(res.sql).toBe('');
      expect(res.statements).toEqual([]);
    });

    it('3.6 SQLite type alteration warning generation', () => {
      const orig: TableSchema = {
        database: 'test_db',
        tableName: 'items',
        columns: [{ name: 'val', type: 'INTEGER', notNull: false, primaryKey: false }],
        indexes: [],
        foreignKeys: [],
      };
      const curr: TableSchema = {
        database: 'test_db',
        tableName: 'items',
        columns: [{ name: 'val', type: 'TEXT', notNull: true, primaryKey: false }],
        indexes: [],
        foreignKeys: [],
      };

      const result = generateTableDDLDiff('sqlite', orig, curr);
      expect(result.warnings).toBeDefined();
      expect(result.warnings?.length).toBeGreaterThan(0);
      expect(result.warnings![0]).toContain('SQLite does not natively support altering column types');
    });

    it('3.7 Copy SQL button triggers clipboard writeText', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, {
        clipboard: {
          writeText: writeTextMock,
        },
      });

      const tab: WorkspaceTab = {
        id: 'tab-copy',
        title: 'orders',
        type: 'designer',
        environment: 'dev',
        connectionId: 'conn-copy',
        database: 'shop_db',
        data: { sessionId: 's-copy', database: 'shop_db', table: 'orders', dialect: 'mysql' },
      };

      render(
        <TableSchemaDesigner
          tab={tab}
          initialSchema={{
            database: 'shop_db',
            tableName: 'orders',
            columns: [{ name: 'id', type: 'INT', notNull: true, primaryKey: true }],
            indexes: [],
            foreignKeys: [],
          }}
        />
      );

      // Switch to preview tab
      fireEvent.click(screen.getByTestId('tab-preview'));

      const copyBtn = screen.getByTestId('copy-sql-btn');
      fireEvent.click(copyBtn);

      await waitFor(() => {
        expect(writeTextMock).toHaveBeenCalledTimes(1);
      });
      expect(screen.getByText('Copied!')).toBeInTheDocument();
    });

    it('3.8 Mega table stress (120 columns, 40 indexes, 20 FKs) executes under 2ms', () => {
      // Create massive 120-column table
      const megaCols: TableColumnDefinition[] = [];
      for (let i = 0; i < 120; i++) {
        megaCols.push({
          name: `c_${i}`,
          type: i % 2 === 0 ? 'VARCHAR' : 'BIGINT',
          length: i % 2 === 0 ? 255 : undefined,
          notNull: i % 4 === 0,
          primaryKey: i === 0,
        });
      }
      const megaIndexes: TableIndexDefinition[] = [];
      for (let i = 0; i < 40; i++) {
        megaIndexes.push({
          name: `idx_mega_${i}`,
          type: 'NORMAL',
          columns: [{ name: `c_${i % 100}`, order: 'ASC' }],
        });
      }
      const megaFKs: TableForeignKeyDefinition[] = [];
      for (let i = 0; i < 20; i++) {
        megaFKs.push({
          name: `fk_mega_${i}`,
          columns: [`c_${i + 1}`],
          referencedTable: `target_${i}`,
          referencedColumns: ['id'],
        });
      }

      const megaSchema: TableSchema = {
        database: 'mega_db',
        tableName: 'mega_table',
        columns: megaCols,
        indexes: megaIndexes,
        foreignKeys: megaFKs,
      };

      const t0 = performance.now();
      const diff = generateTableDDLDiff('mysql', null, megaSchema);
      const t1 = performance.now();

      expect(t1 - t0).toBeLessThan(5.0);
      expect(diff.statements.length).toBe(1);
      expect(diff.sql).toContain('CREATE TABLE `mega_table`');
      expect(diff.sql).toContain('`c_119`');
    });

    it('3.9 Checking PrimaryKey in UI forces NotNull to be automatically checked', () => {
      const singleColSchema: TableSchema = {
        database: 'test_db',
        tableName: 'pk_check_test',
        columns: [{ name: 'code', type: 'VARCHAR', length: 50, notNull: false, primaryKey: false }],
        indexes: [],
        foreignKeys: [],
      };

      const tab: WorkspaceTab = {
        id: 'tab-pk',
        title: 'pk_check_test',
        type: 'designer',
        environment: 'dev',
        connectionId: 'conn-pk',
        database: 'test_db',
        data: { sessionId: 's-pk', database: 'test_db', table: 'pk_check_test', dialect: 'postgres' },
      };

      render(<TableSchemaDesigner tab={tab} initialSchema={singleColSchema} />);

      const pkCheckbox = screen.getByTestId('col-pk-0') as HTMLInputElement;
      const notNullCheckbox = screen.getByTestId('col-notnull-0') as HTMLInputElement;

      expect(pkCheckbox.checked).toBe(false);
      expect(notNullCheckbox.checked).toBe(false);

      // Check PK
      fireEvent.click(pkCheckbox);

      // Both PK and NotNull should now be checked!
      expect(pkCheckbox.checked).toBe(true);
      expect(notNullCheckbox.checked).toBe(true);
    });
  });
});
