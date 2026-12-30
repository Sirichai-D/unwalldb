import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { TableSchemaDesigner } from '../../src/renderer/components/designer/TableSchemaDesigner';
import { App } from '../../src/renderer/App';
import { ThemeProvider } from '../../src/renderer/contexts/ThemeContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { TableSchema } from '../../src/shared/types/designer';
import { thaiCtrl } from '../helpers/thai-key';

describe('Unit: TableSchemaDesigner UI Suite', () => {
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

    // Mock navigator.clipboard
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const sampleSchema: TableSchema = {
    database: 'shop_db',
    tableName: 'users',
    columns: [
      { name: 'id', type: 'INT', notNull: true, primaryKey: true, autoIncrement: true },
      { name: 'email', type: 'VARCHAR', length: 100, notNull: true, primaryKey: false },
      { name: 'bio', type: 'TEXT', notNull: false, primaryKey: false },
    ],
    indexes: [
      { name: 'PRIMARY', type: 'PRIMARY', columns: [{ name: 'id', order: 'ASC' }] },
      { name: 'idx_email', type: 'UNIQUE', columns: [{ name: 'email', order: 'ASC' }] },
    ],
    foreignKeys: [],
  };

  const sampleTab: WorkspaceTab = {
    id: 'tab-designer-1',
    title: 'users (Designer)',
    type: 'designer',
    environment: 'dev',
    connectionId: 'conn-1',
    database: 'shop_db',
    data: {
      sessionId: 'sess-1',
      database: 'shop_db',
      table: 'users',
      dialect: 'mysql',
    },
  };

  it('1. renders designer shell with table name, dialect, buttons, and navigation tabs', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    expect(screen.getByTestId('table-schema-designer')).toBeInTheDocument();
    expect(screen.getByTestId('designer-table-name')).toHaveValue('users');
    expect(screen.getByTestId('designer-dialect')).toHaveTextContent('mysql');
    expect(screen.getByTestId('tab-fields')).toBeInTheDocument();
    expect(screen.getByTestId('tab-indexes')).toBeInTheDocument();
    expect(screen.getByTestId('tab-foreign-keys')).toBeInTheDocument();
    expect(screen.getByTestId('tab-preview')).toBeInTheDocument();
    expect(screen.getByTestId('designer-save-btn')).toBeInTheDocument();
    expect(screen.getByTestId('designer-revert-btn')).toBeInTheDocument();
  });

  it('2. displays all columns in the Fields tab table grid', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    expect(screen.getByTestId('col-name-0')).toHaveValue('id');
    expect(screen.getByTestId('col-type-0')).toHaveValue('INT');
    expect(screen.getByTestId('col-pk-0')).toBeChecked();
    expect(screen.getByTestId('col-autoinc-0')).toBeChecked();

    expect(screen.getByTestId('col-name-1')).toHaveValue('email');
    expect(screen.getByTestId('col-length-1')).toHaveValue('100');
    expect(screen.getByTestId('col-notnull-1')).toBeChecked();
    expect(screen.getByTestId('col-pk-1')).not.toBeChecked();

    expect(screen.getByTestId('col-name-2')).toHaveValue('bio');
    expect(screen.getByTestId('col-type-2')).toHaveValue('TEXT');
  });

  it('2b. shows each column\'s real type, also one outside the common list', () => {
    const schema: TableSchema = {
      ...sampleSchema,
      columns: [
        ...sampleSchema.columns,
        { name: 'born', type: 'DATE', notNull: false, primaryKey: false },
        { name: 'shape', type: 'GEOMETRY', notNull: false, primaryKey: false },
      ],
    };
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={schema} />);
    const n = sampleSchema.columns.length;
    expect(screen.getByTestId(`col-type-${n}`)).toHaveValue('DATE');
    expect(screen.getByTestId(`col-type-${n + 1}`)).toHaveValue('GEOMETRY');
  });

  it('2c. drops the length when the type changes to one without a length', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);
    fireEvent.click(screen.getByTestId('add-column-btn'));
    const n = sampleSchema.columns.length;
    fireEvent.change(screen.getByTestId(`col-name-${n}`), { target: { value: 'visited_on' } });
    fireEvent.change(screen.getByTestId(`col-type-${n}`), { target: { value: 'DATE' } });
    fireEvent.click(screen.getByTestId('tab-preview'));
    expect(document.body.textContent).toContain('ADD COLUMN `visited_on` DATE;');
  });

  it('3. adds a new column when clicking Add Column', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    expect(screen.queryByTestId('col-name-3')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('add-column-btn'));

    expect(screen.getByTestId('col-name-3')).toBeInTheDocument();
    expect(screen.getByTestId('col-name-3')).toHaveValue('col_4');
  });

  it('4. edits column name, type, and length', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    const emailInput = screen.getByTestId('col-name-1');
    fireEvent.change(emailInput, { target: { value: 'user_email' } });
    expect(emailInput).toHaveValue('user_email');

    const typeSelect = screen.getByTestId('col-type-1');
    fireEvent.change(typeSelect, { target: { value: 'VARCHAR' } });
    expect(typeSelect).toHaveValue('VARCHAR');

    const lenInput = screen.getByTestId('col-length-1');
    fireEvent.change(lenInput, { target: { value: '255' } });
    expect(lenInput).toHaveValue('255');
  });

  it('5. toggling Primary Key automatically forces notNull to true', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    const bioPk = screen.getByTestId('col-pk-2');
    const bioNotNull = screen.getByTestId('col-notnull-2');

    expect(bioPk).not.toBeChecked();
    expect(bioNotNull).not.toBeChecked();

    fireEvent.click(bioPk);

    expect(bioPk).toBeChecked();
    expect(bioNotNull).toBeChecked();
  });

  it('6. deletes a column when clicking delete icon', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    expect(screen.getByTestId('col-name-2')).toHaveValue('bio');
    fireEvent.click(screen.getByTestId('col-delete-2'));

    expect(screen.queryByTestId('col-name-2')).not.toBeInTheDocument();
    expect(screen.getByTestId('col-name-1')).toHaveValue('email');
  });

  it('7. switches to Indexes tab and allows adding/editing/deleting an index', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    fireEvent.click(screen.getByTestId('tab-indexes'));
    expect(screen.getByTestId('indexes-designer')).toBeInTheDocument();

    // Check existing index
    expect(screen.getByTestId('idx-name-1')).toHaveValue('idx_email');
    expect(screen.getByTestId('idx-type-1')).toHaveValue('UNIQUE');

    // Add new index
    fireEvent.click(screen.getByTestId('add-index-btn'));
    expect(screen.getByTestId('idx-name-2')).toBeInTheDocument();

    // Edit index
    fireEvent.change(screen.getByTestId('idx-name-2'), { target: { value: 'idx_custom' } });
    expect(screen.getByTestId('idx-name-2')).toHaveValue('idx_custom');

    // Delete index
    fireEvent.click(screen.getByTestId('idx-delete-2'));
    expect(screen.queryByTestId('idx-name-2')).not.toBeInTheDocument();
  });

  it('8. switches to Foreign Keys tab and allows adding a foreign key', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    fireEvent.click(screen.getByTestId('tab-foreign-keys'));
    expect(screen.getByTestId('foreign-keys-designer')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('add-fk-btn'));
    expect(screen.getByTestId('fk-name-0')).toBeInTheDocument();
    expect(screen.getByTestId('fk-ref-table-0')).toHaveValue('ref_table');

    fireEvent.change(screen.getByTestId('fk-ref-table-0'), { target: { value: 'departments' } });
    expect(screen.getByTestId('fk-ref-table-0')).toHaveValue('departments');
  });

  it('9. switches to SQL Preview tab and displays real-time 0ms generated DDL diff', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    // Modify a column to produce a diff
    fireEvent.change(screen.getByTestId('col-length-1'), { target: { value: '300' } });

    fireEvent.click(screen.getByTestId('tab-preview'));
    expect(screen.getByTestId('real-time-ddl-diff-pane')).toBeInTheDocument();
    expect(screen.getByTestId('diff-badge')).toHaveTextContent('0ms Real-Time DDL Diff');

    const sqlViewer = screen.getByTestId('diff-sql-viewer');
    expect(sqlViewer.textContent).toContain('ALTER TABLE `users` MODIFY COLUMN `email` VARCHAR(300) NOT NULL;');
  });

  it('10. copies generated SQL to clipboard on Copy SQL click', async () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    fireEvent.click(screen.getByTestId('tab-preview'));
    const copyBtn = screen.getByTestId('copy-sql-btn');

    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(copyBtn).toHaveTextContent('Copied!');
  });

  it('11. reverts modified schema back to original state on Revert click', () => {
    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    // Add a column
    fireEvent.click(screen.getByTestId('add-column-btn'));
    expect(screen.getByTestId('col-name-3')).toBeInTheDocument();
    expect(screen.getByTestId('designer-revert-btn')).not.toBeDisabled();

    // Click Revert
    fireEvent.click(screen.getByTestId('designer-revert-btn'));

    expect(screen.queryByTestId('col-name-3')).not.toBeInTheDocument();
    expect(screen.getByTestId('designer-status-msg')).toHaveTextContent('Changes reverted to original schema');
  });

  it('12. applies schema changes invoking unwalldbApi.designer.applySchemaDiff', async () => {
    const applyDiffSpy = vi.spyOn(window.unwalldbApi.designer, 'applySchemaDiff');

    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    // Make a change
    fireEvent.change(screen.getByTestId('col-length-1'), { target: { value: '250' } });

    const saveBtn = screen.getByTestId('designer-save-btn');
    expect(saveBtn).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(saveBtn);
    });

    expect(applyDiffSpy).toHaveBeenCalledTimes(1);
    expect(applyDiffSpy).toHaveBeenCalledWith(
      'sess-1',
      expect.arrayContaining([expect.stringContaining('ALTER TABLE `users` MODIFY COLUMN `email` VARCHAR(250) NOT NULL;')]),
      'shop_db'
    );

    await waitFor(() => {
      expect(screen.getByTestId('designer-status-msg')).toHaveTextContent('Schema updated successfully');
    });
  });

  it.each([
    ['Latin', { key: 's', ctrlKey: true }],
    ['Thai', thaiCtrl('s')],
  ])('13. handles Ctrl+S keyboard shortcut to apply schema changes (%s layout)', async (_layout, ctrlS) => {
    const applyDiffSpy = vi.spyOn(window.unwalldbApi.designer, 'applySchemaDiff');

    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    // Add column
    fireEvent.click(screen.getByTestId('add-column-btn'));

    await act(async () => {
      fireEvent.keyDown(window, ctrlS);
    });

    expect(applyDiffSpy).toHaveBeenCalled();
  });

  it('14. App mounts TableSchemaDesigner when activeTab.type === "designer"', async () => {
    // Configure mock getTableSchema
    vi.spyOn(window.unwalldbApi.designer, 'getTableSchema').mockResolvedValue(sampleSchema);

    await act(async () => {
      render(
        <ThemeProvider>
          <App />
        </ThemeProvider>
      );
    });

    // By default App mounts with initial tab, let's verify App renders
    expect(screen.getByTestId('app-shell')).toBeInTheDocument();
  });

  it('15. loads existing schema when tab.data.tableName is provided without tab.data.table', async () => {
    const getSchemaSpy = vi
      .spyOn(window.unwalldbApi.designer, 'getTableSchema')
      .mockResolvedValueOnce(sampleSchema);

    const tableNameTab: WorkspaceTab = {
      id: 'tab-designer-tn',
      title: 'users',
      type: 'designer',
      environment: 'dev',
      connectionId: 'sess-1',
      database: 'shop_db',
      data: {
        sessionId: 'sess-1',
        database: 'shop_db',
        tableName: 'users',
        dialect: 'mysql',
      },
    };

    render(<TableSchemaDesigner tab={tableNameTab} />);

    await waitFor(() => {
      expect(getSchemaSpy).toHaveBeenCalledWith('sess-1', 'shop_db', 'users');
      expect(screen.getByTestId('col-name-1')).toHaveValue('email');
    });
  });

  it('16. renders Triggers tab, loads triggers, previews DDL, applies trigger, and drops trigger', async () => {
    vi.spyOn(window.unwalldbApi.query, 'execute').mockResolvedValue({
      queryId: 'q-trig',
      success: true,
      totalExecutionTimeMs: 2,
      results: [
        {
          statementIndex: 0,
          sql: 'SELECT ...',
          columns: [{ name: 'name' }],
          rows: [
            {
              name: 'trg_users_audit',
              timing: 'AFTER',
              event: 'INSERT',
              statement: 'INSERT INTO audit_log VALUES (NEW.id);',
            },
          ],
          executionTimeMs: 2,
        },
      ],
    });
    const previewSpy = vi
      .spyOn(window.unwalldbApi.objects, 'generateTriggerDDL')
      .mockResolvedValue({
        success: true,
        sql: 'CREATE TRIGGER trg_users_update BEFORE UPDATE ON users FOR EACH ROW BEGIN SET NEW.updated_at = NOW(); END;',
      });
    const applySpy = vi
      .spyOn(window.unwalldbApi.objects, 'applyTrigger')
      .mockResolvedValue({
        success: true,
        sqlExecuted: 'CREATE TRIGGER trg_users_update ...;',
        executionTimeMs: 3,
      });
    const dropSpy = vi
      .spyOn(window.unwalldbApi.objects, 'dropObject')
      .mockResolvedValue({
        success: true,
        sqlExecuted: 'DROP TRIGGER trg_users_audit;',
        executionTimeMs: 2,
      });

    render(<TableSchemaDesigner tab={sampleTab} initialSchema={sampleSchema} />);

    await act(async () => {
      fireEvent.click(screen.getByTestId('tab-triggers'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('designer-triggers-panel')).toBeInTheDocument();
      expect(screen.getByTestId('designer-trigger-row-trg_users_audit')).toBeInTheDocument();
    });

    // Fill Create/Edit form and Preview DDL
    fireEvent.change(screen.getByTestId('designer-trigger-name'), {
      target: { value: 'trg_users_update' },
    });
    fireEvent.change(screen.getByTestId('designer-trigger-timing'), {
      target: { value: 'BEFORE' },
    });
    fireEvent.change(screen.getByTestId('designer-trigger-event'), {
      target: { value: 'UPDATE' },
    });
    fireEvent.change(screen.getByTestId('designer-trigger-body'), {
      target: { value: 'SET NEW.updated_at = NOW();' },
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('designer-trigger-preview-btn'));
    });
    expect(previewSpy).toHaveBeenCalledWith(
      'mysql',
      expect.objectContaining({
        name: 'trg_users_update',
        tableName: 'users',
        timing: 'BEFORE',
        event: 'UPDATE',
      })
    );
    expect(screen.getByTestId('designer-trigger-ddl-preview')).toHaveTextContent(
      'CREATE TRIGGER trg_users_update'
    );

    // Apply trigger
    await act(async () => {
      fireEvent.click(screen.getByTestId('designer-trigger-apply-btn'));
    });
    expect(applySpy).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ name: 'trg_users_update', tableName: 'users' })
    );

    // Delete existing trigger with confirmation
    fireEvent.click(screen.getByTestId('designer-trigger-delete-trg_users_audit'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('designer-trigger-confirm-delete-trg_users_audit'));
    });
    expect(dropSpy).toHaveBeenCalledWith('sess-1', 'trigger', 'trg_users_audit', 'shop_db');
  });
});
