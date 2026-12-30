import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { VirtualDataGrid, generateStagedSql } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { TableColumnMeta, StagedRowState } from '../../src/shared/types/table';

describe('Unit: VirtualDataGrid Component Suite', () => {
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      value: 800,
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      value: 800,
    });

    // Mock clipboard API
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  afterEach(() => {
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    }
    if (originalOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
    }
    vi.restoreAllMocks();
  });

  const mockColumns: TableColumnMeta[] = [
    { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
    { name: 'name', type: 'TEXT', nullable: false, isPrimaryKey: false },
    { name: 'score', type: 'REAL', nullable: true, isPrimaryKey: false },
    { name: 'status', type: 'TEXT', nullable: false, isPrimaryKey: false },
  ];

  const mockRows = [
    { id: 1, name: 'Alice', score: 95.5, status: 'active' },
    { id: 2, name: 'Bob', score: 82.0, status: 'pending' },
    { id: 3, name: 'Charlie', score: null, status: 'inactive' },
    { id: 4, name: 'Diana', score: 88.0, status: 'active' },
    { id: 5, name: 'Evan', score: 76.5, status: 'active' },
  ];

  const mockTab: WorkspaceTab = {
    id: 'tab-table-1',
    title: 'users',
    type: 'table',
    environment: 'dev',
    isDirty: false,
    data: {
      tableName: 'users',
      dialect: 'sqlite',
    },
  };

  const renderGrid = (rows = mockRows, columns = mockColumns) => {
    return render(
      <WorkspaceProvider>
        <VirtualDataGrid tab={mockTab} initialRows={rows} initialColumns={columns} />
      </WorkspaceProvider>
    );
  };

  describe('Rendering & Zero DOM Bloating', () => {
    it('renders column headers and table records accurately', () => {
      renderGrid();

      expect(screen.getByTestId('grid-header-id')).toBeInTheDocument();
      expect(screen.getByTestId('grid-header-name')).toBeInTheDocument();
      expect(screen.getByTestId('grid-header-score')).toBeInTheDocument();
      expect(screen.getByTestId('grid-header-status')).toBeInTheDocument();

      expect(screen.getByText('Alice')).toBeInTheDocument();
      expect(screen.getByText('Bob')).toBeInTheDocument();
      expect(screen.getByText('(NULL)')).toBeInTheDocument();
    });

    it('bounds rendered DOM rows strictly for large datasets (400,000 virtual rows)', () => {
      // Generate synthetic 400,000 rows array
      const bigRows = Array.from({ length: 400_000 }, (_, i) => ({
        id: i + 1,
        name: `User_${i + 1}`,
        score: (i * 1.5) % 100,
        status: i % 2 === 0 ? 'active' : 'inactive',
      }));

      const { container } = renderGrid(bigRows);

      // Verify total virtual body height = 400,000 * 32px = 12,800,000px
      const virtualBody = screen.getByTestId('virtual-grid-body');
      expect(virtualBody.style.height).toBe(`${400_000 * 32}px`);

      // Verify active DOM nodes count is bounded (never renders 400k nodes)
      const mountedRows = container.querySelectorAll('.virtual-grid-row');
      expect(mountedRows.length).toBeLessThanOrEqual(60);
      expect(mountedRows.length).toBeGreaterThan(0);
    });
  });

  describe('Sorting Cycle', () => {
    it('cycles sort state None -> ASC -> DESC -> None on header click', () => {
      renderGrid();

      const nameHeader = screen.getByTestId('grid-header-name');

      // 1. First click -> ASC
      fireEvent.click(nameHeader);
      expect(screen.getByTestId('sort-icon-name')).toBeInTheDocument();

      // 2. Second click -> DESC
      fireEvent.click(nameHeader);
      expect(screen.getByTestId('sort-icon-name')).toBeInTheDocument();

      // 3. Third click -> None
      fireEvent.click(nameHeader);
      expect(screen.queryByTestId('sort-icon-name')).not.toBeInTheDocument();
    });
  });

  describe('Filter Bar Component', () => {
    it('toggles filter bar and adds new filter conditions', () => {
      renderGrid();

      // Open filter bar
      const toggleBtn = screen.getByTestId('grid-toggle-filter-btn');
      fireEvent.click(toggleBtn);
      expect(screen.getByTestId('grid-filter-bar')).toBeInTheDocument();

      // Click Add Condition
      const addBtn = screen.getByTestId('filter-add-btn');
      fireEvent.click(addBtn);

      const conditionsList = screen.getByTestId('filter-conditions-list');
      expect(conditionsList.children.length).toBe(1);

      // Master toggle checkbox
      const masterToggle = screen.getByTestId('filter-master-toggle');
      fireEvent.click(masterToggle);
      expect(screen.getByTestId('grid-filter-bar')).toHaveClass('filter-disabled');
    });
  });

  describe('Find Bar Component & Match Highlighting', () => {
    it('opens FindBar via toolbar and matches search text across rows', () => {
      renderGrid();

      const toggleFindBtn = screen.getByTestId('grid-toggle-find-btn');
      fireEvent.click(toggleFindBtn);

      const findInput = screen.getByTestId('find-input');
      expect(findInput).toBeInTheDocument();

      // Type query
      fireEvent.change(findInput, { target: { value: 'Alice' } });

      const matchCount = screen.getByTestId('find-match-count');
      expect(matchCount.textContent).toBe('1 of 1');

      // Verify highlighted mark
      const highlight = screen.getByTestId('search-highlight');
      expect(highlight.textContent).toBe('Alice');

      // Close find bar
      const closeBtn = screen.getByTestId('find-close-btn');
      fireEvent.click(closeBtn);
      expect(screen.queryByTestId('grid-find-bar')).not.toBeInTheDocument();
    });
  });

  describe('Inline Cell Editing & Dirty Staging', () => {
    it('activates edit mode on double-click, stages dirty state with corner marker and Esc reverts', () => {
      renderGrid();

      const aliceCell = screen.getByTestId('data-cell-0-name');
      expect(aliceCell).not.toHaveClass('is-dirty');

      // Double-click to start edit
      fireEvent.doubleClick(aliceCell);
      const editorInput = screen.getByTestId('cell-editor-input') as HTMLInputElement;
      expect(editorInput).toBeInTheDocument();

      // Change value and commit with Enter
      fireEvent.change(editorInput, { target: { value: 'Alice Wonderland' } });
      fireEvent.keyDown(editorInput, { key: 'Enter' });

      // Verify cell is now marked dirty
      expect(aliceCell).toHaveClass('data-cell-dirty');
      expect(screen.getByText('Alice Wonderland')).toBeInTheDocument();

      // Verify SQL Preview footer appeared
      expect(screen.getByTestId('sql-preview-footer')).toBeInTheDocument();
      expect(screen.getByTestId('sql-preview-badge')).toHaveTextContent('1 unsaved change');

      // Double click again and press Escape to cancel
      fireEvent.doubleClick(aliceCell);
      const editorInput2 = screen.getByTestId('cell-editor-input');
      fireEvent.change(editorInput2, { target: { value: 'Alice Reverted' } });
      fireEvent.keyDown(editorInput2, { key: 'Escape' });

      // Remains previous committed value
      expect(screen.getByText('Alice Wonderland')).toBeInTheDocument();
    });
  });

  describe('Context Menu & Clipboard Operations', () => {
    it('opens context menu on right click and supports TSV, CSV, and INSERT copy', async () => {
      renderGrid();

      const bobCell = screen.getByTestId('data-cell-1-name');
      fireEvent.contextMenu(bobCell);

      expect(screen.getByTestId('grid-context-menu')).toBeInTheDocument();

      // 1. Copy Cell
      const copyCellBtn = screen.getByTestId('menu-copy-cell');
      fireEvent.click(copyCellBtn);
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Bob');

      // Re-open menu
      fireEvent.contextMenu(bobCell);

      // 2. Copy TSV
      const copyTsvBtn = screen.getByTestId('menu-copy-tsv');
      fireEvent.click(copyTsvBtn);
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('2\tBob\t82\tpending');

      // Re-open menu
      fireEvent.contextMenu(bobCell);

      // 3. Copy CSV
      const copyCsvBtn = screen.getByTestId('menu-copy-csv');
      fireEvent.click(copyCsvBtn);
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('2,Bob,82,pending');

      // Re-open menu
      fireEvent.contextMenu(bobCell);

      // 4. Copy INSERT INTO
      const copyInsertBtn = screen.getByTestId('menu-copy-insert');
      fireEvent.click(copyInsertBtn);
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        'INSERT INTO "users" ("id", "name", "score", "status") VALUES (2, \'Bob\', 82, \'pending\');'
      );
    });

    it('sets cell to NULL from context menu and marks cell dirty', () => {
      renderGrid();

      const bobCell = screen.getByTestId('data-cell-1-name');
      fireEvent.contextMenu(bobCell);

      const setNullBtn = screen.getByTestId('menu-set-null');
      fireEvent.click(setNullBtn);

      expect(bobCell).toHaveClass('data-cell-dirty');
      expect(bobCell).toHaveTextContent('(NULL)');
    });

    it('stages row deletion from context menu', () => {
      const { container } = renderGrid();

      const charlieCell = screen.getByTestId('data-cell-2-name');
      fireEvent.contextMenu(charlieCell);

      const deleteRowBtn = screen.getByTestId('menu-delete-row');
      fireEvent.click(deleteRowBtn);

      const deletedRow = container.querySelector('.virtual-grid-row.row-deleted');
      expect(deletedRow).toBeInTheDocument();
    });
  });

  describe('SQL Generator Engine', () => {
    it('generates dialect-specific UPDATE and DELETE statements', () => {
      const dirtyRows: StagedRowState[] = [
        {
          rowKey: 'id:1',
          rowIndex: 0,
          primaryKeyValues: { id: 1 },
          originalRow: { id: 1, name: 'Alice', status: 'active' },
          stagedCells: {
            name: {
              columnName: 'name',
              originalValue: 'Alice',
              currentValue: 'Alice Wonderland',
              isDirty: true,
              updatedAt: Date.now(),
            },
          },
          status: 'modified',
          stagedAt: Date.now(),
        },
        {
          rowKey: 'id:3',
          rowIndex: 2,
          primaryKeyValues: { id: 3 },
          originalRow: { id: 3, name: 'Charlie', status: 'inactive' },
          stagedCells: {},
          status: 'deleted',
          stagedAt: Date.now(),
        },
      ];

      const sqliteSql = generateStagedSql('users', 'sqlite', dirtyRows);
      expect(sqliteSql).toContain('UPDATE "users" SET "name" = \'Alice Wonderland\' WHERE "id" = 1;');
      expect(sqliteSql).toContain('DELETE FROM "users" WHERE "id" = 3;');

      const mysqlSql = generateStagedSql('users', 'mysql', dirtyRows);
      expect(mysqlSql).toContain('UPDATE `users` SET `name` = \'Alice Wonderland\' WHERE `id` = 1;');
      expect(mysqlSql).toContain('DELETE FROM `users` WHERE `id` = 3;');
    });
  });

  describe('DATA-01: Subviews, Draft Guard, Sort & Export Scope', () => {
    it('switches between Data, Structure, and SQL Preview subviews while preserving staged edits', () => {
      renderGrid();

      // Stage an edit in Data view
      const aliceCell = screen.getByTestId('data-cell-0-name');
      fireEvent.doubleClick(aliceCell);
      const editorInput = screen.getByTestId('cell-editor-input');
      fireEvent.change(editorInput, { target: { value: 'Alice Preserved' } });
      fireEvent.keyDown(editorInput, { key: 'Enter' });

      // Switch to SQL Preview subview and verify staged SQL is shown
      fireEvent.click(screen.getByTestId('grid-subview-sql'));
      expect(screen.getByTestId('grid-sql-preview-panel')).toBeInTheDocument();
      expect(screen.getByTestId('grid-sql-preview-code')).toHaveTextContent(
        'UPDATE "users" SET "name" = \'Alice Preserved\' WHERE "id" = 1;'
      );

      // Switch to Structure subview
      fireEvent.click(screen.getByTestId('grid-subview-structure'));
      expect(screen.getByTestId('table-schema-designer')).toBeInTheDocument();

      // Switch back to Data subview -> staged edit is still preserved
      fireEvent.click(screen.getByTestId('grid-subview-data'));
      expect(screen.getByText('Alice Preserved')).toBeInTheDocument();
    });

    it('guards Refresh against silent draft loss with Save / Discard / Cancel banner', () => {
      renderGrid();

      const aliceCell = screen.getByTestId('data-cell-0-name');
      fireEvent.doubleClick(aliceCell);
      const editorInput = screen.getByTestId('cell-editor-input');
      fireEvent.change(editorInput, { target: { value: 'Alice Unsaved' } });
      fireEvent.keyDown(editorInput, { key: 'Enter' });

      fireEvent.click(screen.getByTestId('grid-refresh-btn'));
      expect(screen.getByTestId('grid-draft-guard-banner')).toBeInTheDocument();

      // Cancel keeps draft intact
      fireEvent.click(screen.getByTestId('grid-draft-guard-cancel'));
      expect(screen.queryByTestId('grid-draft-guard-banner')).not.toBeInTheDocument();
      expect(screen.getByText('Alice Unsaved')).toBeInTheDocument();

      // Trigger Refresh again and Discard reverts draft
      fireEvent.click(screen.getByTestId('grid-refresh-btn'));
      fireEvent.click(screen.getByTestId('grid-draft-guard-discard'));
      expect(screen.queryByTestId('sql-preview-footer')).not.toBeInTheDocument();
    });

    it('supports Sort bar and explicit Export scope menu', () => {
      const onOpenExport = vi.fn();
      render(
        <WorkspaceProvider>
          <VirtualDataGrid
            tab={mockTab}
            initialRows={mockRows}
            initialColumns={mockColumns}
            onOpenExport={onOpenExport}
          />
        </WorkspaceProvider>
      );

      // Sort bar
      fireEvent.click(screen.getByTestId('grid-toggle-sort-btn'));
      expect(screen.getByTestId('grid-sort-bar')).toBeInTheDocument();
      fireEvent.change(screen.getByTestId('grid-sort-col-select'), { target: { value: 'name' } });
      fireEvent.change(screen.getByTestId('grid-sort-dir-select'), { target: { value: 'DESC' } });
      fireEvent.click(screen.getByTestId('grid-sort-apply-btn'));
      expect(screen.getByTestId('sort-icon-name')).toBeInTheDocument();

      // Export scope menu: Current Page hands over the rows as shown (sorted by name DESC)
      fireEvent.click(screen.getByTestId('grid-export-btn'));
      expect(screen.getByTestId('grid-export-menu')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('grid-export-current-page'));

      expect(onOpenExport).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'default-session',
          database: '',
          table: 'users',
          dialect: 'sqlite',
          scope: 'current_page',
        })
      );
      expect(onOpenExport.mock.calls[0][0].rows.map((r: any) => r.name)).toEqual([
        'Evan',
        'Diana',
        'Charlie',
        'Bob',
        'Alice',
      ]);
    });

    it('Export > Selected Row and Filtered Rows hand over the row or the active filter, and are disabled without one', () => {
      const onOpenExport = vi.fn();
      render(
        <WorkspaceProvider>
          <VirtualDataGrid tab={mockTab} initialRows={mockRows} initialColumns={mockColumns} onOpenExport={onOpenExport} />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('grid-export-btn'));
      expect(screen.getByTestId('grid-export-selected-rows')).toBeDisabled();
      expect(screen.getByTestId('grid-export-filtered-rows')).toBeDisabled();
      fireEvent.click(screen.getByTestId('grid-export-btn'));

      // select Bob's row
      fireEvent.click(screen.getByTestId('data-cell-1-name'));
      fireEvent.click(screen.getByTestId('grid-export-btn'));
      expect(screen.getByTestId('grid-export-selected-rows')).toHaveTextContent('Selected Row');
      fireEvent.click(screen.getByTestId('grid-export-selected-rows'));
      expect(onOpenExport).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: 'selected_rows', rows: [mockRows[1]] })
      );

      // add a filter id = 4
      fireEvent.click(screen.getByTestId('grid-toggle-filter-btn'));
      fireEvent.click(screen.getByTestId('filter-add-btn'));
      const valueInput = screen.getByTestId(/^filter-value-input-/);
      fireEvent.change(valueInput, { target: { value: '4' } });
      fireEvent.click(screen.getByTestId('filter-apply-btn'));

      fireEvent.click(screen.getByTestId('grid-export-btn'));
      fireEvent.click(screen.getByTestId('grid-export-filtered-rows'));
      expect(onOpenExport).toHaveBeenLastCalledWith(
        expect.objectContaining({
          scope: 'filtered_rows',
          filters: [{ column: 'id', operator: '=', value: '4' }],
          orderBy: [],
        })
      );
      expect(onOpenExport.mock.lastCall![0].rows).toBeUndefined();
    });

    it('opens a new query tab with initial SELECT SQL when grid-subview-new-query is clicked', () => {
      let latestTabs: any[] = [];
      const TabSpy = () => {
        const { tabs } = useWorkspace();
        latestTabs = tabs;
        return null;
      };

      render(
        <WorkspaceProvider initialTabs={[mockTab]}>
          <TabSpy />
          <VirtualDataGrid tab={mockTab} initialRows={mockRows} initialColumns={mockColumns} />
        </WorkspaceProvider>
      );

      fireEvent.click(screen.getByTestId('grid-subview-new-query'));
      const queryTab = latestTabs.find((t) => t.type === 'query' && t.title === 'Query @ users');
      expect(queryTab).toBeDefined();
      expect(queryTab.data?.sql).toBe('SELECT * FROM "users" LIMIT 100;');
    });

    it('switches to All Rows (limit: 0) via pagination-show-all-btn and renders dialect/no-PK badges in bottom bar', async () => {
      const querySpy = vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockResolvedValue({
        rows: mockRows,
        columns: mockColumns.map((c) => ({ ...c, isPrimaryKey: false })),
        primaryKeys: [],
        totalRowCount: 5,
        page: 1,
        limit: 0,
        executionTimeMs: 1,
      });

      const noPkColumns = mockColumns.map((c) => ({ ...c, isPrimaryKey: false }));
      renderGrid(mockRows, noPkColumns);

      // Badges are in bottom .grid-pagination-bar, NOT in top .virtual-grid-toolbar
      const topToolbar = screen.getByTestId('virtual-grid-toolbar');
      const bottomBar = screen.getByTestId('grid-pagination-bar');
      expect(within(topToolbar).queryByTestId('grid-dialect-badge')).not.toBeInTheDocument();
      expect(within(topToolbar).queryByTestId('grid-no-pk-warning')).not.toBeInTheDocument();
      expect(within(bottomBar).getByTestId('grid-dialect-badge')).toHaveTextContent('sqlite');
      expect(within(bottomBar).getByTestId('grid-no-pk-warning')).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByTestId('pagination-show-all-btn'));
      });

      expect(querySpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: 'users',
          page: 1,
          limit: 0,
        })
      );
      expect(screen.getByTestId('pagination-page-indicator')).toHaveTextContent('Page 1 of 1');
      expect(screen.getByTestId('pagination-first-btn')).toBeDisabled();
      expect(screen.getByTestId('pagination-prev-btn')).toBeDisabled();
      expect(screen.getByTestId('pagination-next-btn')).toBeDisabled();
      expect(screen.getByTestId('pagination-last-btn')).toBeDisabled();
    });
  });

  describe('Apply Changes reports what the server did', () => {
    const editCell = (row: number, col: string, value: string) => {
      fireEvent.doubleClick(screen.getByTestId(`data-cell-${row}-${col}`));
      const input = screen.getByTestId('cell-editor-input');
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: 'Enter' });
    };

    it('keeps the edits and shows why when the server saves nothing', async () => {
      const apply = vi.spyOn(window.unwalldbApi.table, 'applyTableChanges').mockResolvedValue({
        success: false,
        appliedCount: 0,
        failedIndex: 1,
        error: "Duplicate entry 'Alice' for key 'name'",
        statements: [],
      });
      renderGrid();
      editCell(0, 'status', 'paused');
      editCell(1, 'name', 'Alice');

      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-preview-apply-btn'));
      });

      expect(apply).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('sql-preview-apply-error')).toHaveTextContent(
        "Nothing was saved. Row id = 2: Duplicate entry 'Alice' for key 'name'"
      );
      expect(screen.getByTestId('sql-preview-badge')).toHaveTextContent('2 unsaved changes');
      expect(screen.getByTestId('data-cell-0-status')).toHaveClass('data-cell-dirty');
    });

    it('sends a new row as one INSERT of the cells the user filled in', async () => {
      const apply = vi.spyOn(window.unwalldbApi.table, 'applyTableChanges').mockResolvedValue({
        success: true,
        appliedCount: 1,
        statements: [],
      });
      renderGrid();
      fireEvent.click(screen.getByTestId('grid-add-row-btn'));
      editCell(5, 'name', 'Fay');
      editCell(5, 'status', 'active');

      await act(async () => {
        fireEvent.click(screen.getByTestId('sql-preview-apply-btn'));
      });

      expect(apply).toHaveBeenCalledWith(
        expect.objectContaining({ operations: [{ kind: 'insert', values: { name: 'Fay', status: 'active' } }] })
      );
      expect(screen.queryByTestId('sql-preview-footer')).not.toBeInTheDocument();
    });
  });
});
