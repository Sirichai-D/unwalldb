import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { InspectorDrawer } from '../../src/renderer/components/grid/InspectorDrawer';
import { GridContextMenu } from '../../src/renderer/components/grid/GridContextMenu';
import { WorkspaceProvider, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';
import { MultiTabBar } from '../../src/renderer/components/workspace/MultiTabBar';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { TableColumnMeta } from '../../src/shared/types/table';

describe('Milestone 5 Empirical Adversarial Verification Suite (Challenger 2)', () => {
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

  const baseColumns: TableColumnMeta[] = [
    { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
    { name: 'name', type: 'TEXT', nullable: false, isPrimaryKey: false },
    { name: 'score', type: 'REAL', nullable: true, isPrimaryKey: false },
    { name: 'geom', type: 'GEOMETRY', nullable: true, isPrimaryKey: false },
  ];

  // =========================================================================
  // Target 1: Virtual Scrolling with 400,000+ Rows & DOM Node Limits
  // =========================================================================
  describe('Target 1: 400,000+ Rows Virtual Scrolling & Zero DOM Bloating', () => {
    it('bounds active DOM elements strictly to <= 60 rows for a 400,000 rows dataset', () => {
      const rowCount = 400_000;
      const bigDataset = Array.from({ length: rowCount }, (_, i) => ({
        id: i + 1,
        name: `User_${i + 1}`,
        score: (i * 0.75) % 100,
        geom: `POINT(${100 + (i % 10)} ${13 + (i % 5)})`,
      }));

      const mockTab: WorkspaceTab = {
        id: 'tab-table-400k',
        title: 'big_table',
        type: 'table',
        environment: 'dev',
        isDirty: false,
        data: { tableName: 'big_table', dialect: 'sqlite' },
      };

      const { container } = render(
        <WorkspaceProvider>
          <VirtualDataGrid tab={mockTab} initialRows={bigDataset} initialColumns={baseColumns} />
        </WorkspaceProvider>
      );

      // Verify total virtual body height = 400,000 * 32px = 12,800,000px
      const virtualBody = screen.getByTestId('virtual-grid-body');
      expect(virtualBody.style.height).toBe(`${rowCount * 32}px`);

      // Verify rendered DOM nodes count in virtual container is <= 60 (never 400k)
      const renderedRows = container.querySelectorAll('.virtual-grid-row');
      expect(renderedRows.length).toBeGreaterThan(0);
      expect(renderedRows.length).toBeLessThanOrEqual(60);

      // Verify total rows text in pagination bar
      expect(screen.getByText('400,000')).toBeInTheDocument();
    });

    it('re-renders safely without memory exhaustion when scrolled through virtual space', () => {
      const rowCount = 400_000;
      const bigDataset = Array.from({ length: rowCount }, (_, i) => ({
        id: i + 1,
        name: `User_${i + 1}`,
        score: i * 2,
        geom: null,
      }));

      const mockTab: WorkspaceTab = {
        id: 'tab-table-scroll',
        title: 'scroll_table',
        type: 'table',
        environment: 'dev',
        isDirty: false,
        data: { tableName: 'scroll_table', dialect: 'sqlite' },
      };

      const { container } = render(
        <WorkspaceProvider>
          <VirtualDataGrid tab={mockTab} initialRows={bigDataset} initialColumns={baseColumns} />
        </WorkspaceProvider>
      );

      const scrollContainer = screen.getByTestId('virtual-grid-container');

      // Simulate scroll to middle (offset = 200,000 * 32 = 6,400,000px)
      act(() => {
        fireEvent.scroll(scrollContainer, { target: { scrollTop: 6_400_000 } });
      });

      const rowsAfterScroll = container.querySelectorAll('.virtual-grid-row');
      expect(rowsAfterScroll.length).toBeGreaterThan(0);
      expect(rowsAfterScroll.length).toBeLessThanOrEqual(60);

      // Simulate scroll near end
      act(() => {
        fireEvent.scroll(scrollContainer, { target: { scrollTop: 12_790_000 } });
      });

      const rowsAtEnd = container.querySelectorAll('.virtual-grid-row');
      expect(rowsAtEnd.length).toBeGreaterThan(0);
      expect(rowsAtEnd.length).toBeLessThanOrEqual(60);
    });
  });

  // =========================================================================
  // Target 2: Inspector Drawer Stress & Encoding Edge Cases
  // =========================================================================
  describe('Target 2: Inspector Drawer Encoding, JSON Stress & Spatial Preview', () => {
    describe('2.1 Long Text UTF-8 Multi-byte Encoding', () => {
      it('calculates exact UTF-8 byte count for Thai, Japanese, and Astral Plane Emojis matching TextEncoder', () => {
        const thaiString = 'ทดสอบภาษาไทยใน UnwallDB ระบบจัดการฐานข้อมูลระดับเดสก์ท็อป ประจำปี 2026';
        const kanjiString = '東京特許許可局局長 祇園精舎の鐘の声 諸行無常の響きあり';
        const emojiAstralString = '👨‍👩‍👧‍👦 🚀 💖 🔥 𠮷野家 𝄞 Musical Symbol G Clef';
        const mixedText = `${thaiString}\n${kanjiString}\n${emojiAstralString}`;

        const expectedBytes = new TextEncoder().encode(mixedText).length;

        render(
          <InspectorDrawer
            isOpen={true}
            onClose={vi.fn()}
            selectedCell={{
              rowIndex: 0,
              column: { name: 'content', type: 'TEXT', nullable: true, isPrimaryKey: false },
              value: mixedText,
            }}
          />
        );

        const statsFooter = screen.getByTestId('inspector-text-stats');
        expect(statsFooter).toHaveTextContent(`${expectedBytes} bytes`);
        expect(statsFooter).toHaveTextContent(`${mixedText.length} chars`);
        expect(statsFooter).toHaveTextContent('3 lines');
      });
    });

    describe('2.2 Formatted JSON Stress & Edge Cases', () => {
      it('handles deeply nested JSON structures safely without throwing unhandled exceptions', () => {
        // Construct deeply nested JSON (depth = 80)
        let deepObj: any = { leaf: 'deep value', level: 80 };
        for (let i = 79; i >= 1; i--) {
          deepObj = { level: i, child: deepObj };
        }
        const deepJsonString = JSON.stringify(deepObj);

        render(
          <InspectorDrawer
            isOpen={true}
            onClose={vi.fn()}
            selectedCell={{
              rowIndex: 0,
              column: { name: 'payload', type: 'JSON', nullable: true, isPrimaryKey: false },
              value: deepJsonString,
            }}
          />
        );

        const jsonTabBtn = screen.getByTestId('inspector-tab-json');
        fireEvent.click(jsonTabBtn);

        expect(screen.getByText('Valid JSON')).toBeInTheDocument();
        const jsonContent = screen.getByTestId('inspector-json-content');
        expect(jsonContent.textContent).toContain('"leaf": "deep value"');
      });

      it('renders malformed JSON gracefully with error banner and plain text fallback without crash', () => {
        const malformedJson = '{\n  "broken": true,\n  "unclosed": [1, 2,\n}';

        render(
          <InspectorDrawer
            isOpen={true}
            onClose={vi.fn()}
            selectedCell={{
              rowIndex: 0,
              column: { name: 'payload', type: 'JSON', nullable: true, isPrimaryKey: false },
              value: malformedJson,
            }}
          />
        );

        const jsonTabBtn = screen.getByTestId('inspector-tab-json');
        fireEvent.click(jsonTabBtn);

        expect(screen.getByTestId('json-error-banner')).toBeInTheDocument();
        expect(screen.getByText('Plain Text / Invalid JSON')).toBeInTheDocument();
        expect(screen.getByTestId('inspector-json-content').textContent).toBe(malformedJson);
      });

      it('handles large JSON payload with 10,000 keys without crashing', () => {
        const largeObj: Record<string, number> = {};
        for (let i = 0; i < 10_000; i++) {
          largeObj[`key_${i}`] = i;
        }
        const largeJsonString = JSON.stringify(largeObj);

        render(
          <InspectorDrawer
            isOpen={true}
            onClose={vi.fn()}
            selectedCell={{
              rowIndex: 0,
              column: { name: 'large_data', type: 'JSON', nullable: true, isPrimaryKey: false },
              value: largeJsonString,
            }}
          />
        );

        const jsonTabBtn = screen.getByTestId('inspector-tab-json');
        fireEvent.click(jsonTabBtn);

        expect(screen.getByText('Valid JSON')).toBeInTheDocument();
        const jsonContent = screen.getByTestId('inspector-json-content');
        expect(jsonContent.textContent).toContain('"key_0": 0');
        expect(jsonContent.textContent).toContain('"key_9999": 9999');
      });
    });

    describe('2.3 Spatial WKT Preview Edge Cases', () => {
      it('handles invalid WKT syntax gracefully with empty state instead of throwing unhandled errors', () => {
        const invalidWkts = [
          'POINT(invalid coordinates)',
          'POLYGON((no numbers here))',
          'POINT()',
          'UNKNOWN_WKT(1 2 3)',
        ];

        for (const badWkt of invalidWkts) {
          const { unmount } = render(
            <InspectorDrawer
              isOpen={true}
              onClose={vi.fn()}
              selectedCell={{
                rowIndex: 0,
                column: { name: 'geom', type: 'GEOMETRY', nullable: true, isPrimaryKey: false },
                value: badWkt,
              }}
            />
          );

          const spatialTabBtn = screen.getByTestId('inspector-tab-spatial');
          fireEvent.click(spatialTabBtn);

          expect(screen.getByTestId('spatial-empty-state')).toBeInTheDocument();
          unmount();
        }
      });

      it('parses complex polygon with negative coordinates and correctly calculates SVG bounds', () => {
        // San Francisco / Bay Area approx coords (negative longitude, positive latitude)
        const polyWkt = 'POLYGON((-122.5 37.7, -122.3 37.7, -122.3 37.9, -122.5 37.9, -122.5 37.7))';

        render(
          <InspectorDrawer
            isOpen={true}
            onClose={vi.fn()}
            selectedCell={{
              rowIndex: 0,
              column: { name: 'geom', type: 'GEOMETRY', nullable: true, isPrimaryKey: false },
              value: polyWkt,
            }}
          />
        );

        const spatialTabBtn = screen.getByTestId('inspector-tab-spatial');
        fireEvent.click(spatialTabBtn);

        expect(screen.getByTestId('spatial-preview-container')).toBeInTheDocument();
        expect(screen.getByText('POLYGON')).toBeInTheDocument();
        expect(screen.getByTestId('wkt-polygon-shape')).toBeInTheDocument();

        const boundsFooter = screen.getByTestId('spatial-bounds-footer');
        expect(boundsFooter).toHaveTextContent('X: [-122.5, -122.3]');
        expect(boundsFooter).toHaveTextContent('Y: [37.7, 37.9]');
      });

      it('parses 3D WKT "POINT Z" extracting 2D projection coordinates accurately', () => {
        const point3DWkt = 'POINT Z (100.5 13.75 50.0)';

        render(
          <InspectorDrawer
            isOpen={true}
            onClose={vi.fn()}
            selectedCell={{
              rowIndex: 0,
              column: { name: 'geom', type: 'GEOMETRY', nullable: true, isPrimaryKey: false },
              value: point3DWkt,
            }}
          />
        );

        const spatialTabBtn = screen.getByTestId('inspector-tab-spatial');
        fireEvent.click(spatialTabBtn);

        expect(screen.getByTestId('spatial-preview-container')).toBeInTheDocument();
        expect(screen.getByText('POINT')).toBeInTheDocument();
        expect(screen.getByTestId('wkt-point-circle')).toBeInTheDocument();

        const boundsFooter = screen.getByTestId('spatial-bounds-footer');
        expect(boundsFooter).toHaveTextContent('X: [100.5, 100.5]');
        expect(boundsFooter).toHaveTextContent('Y: [13.75, 13.75]');
      });

      it('handles MULTIPOLYGON safely by falling back to empty state without throwing unhandled exceptions', () => {
        const multiPolyWkt = 'MULTIPOLYGON (((-10 -20, -10 -10, -20 -10, -20 -20, -10 -20)))';

        render(
          <InspectorDrawer
            isOpen={true}
            onClose={vi.fn()}
            selectedCell={{
              rowIndex: 0,
              column: { name: 'geom', type: 'GEOMETRY', nullable: true, isPrimaryKey: false },
              value: multiPolyWkt,
            }}
          />
        );

        const spatialTabBtn = screen.getByTestId('inspector-tab-spatial');
        fireEvent.click(spatialTabBtn);

        expect(screen.getByTestId('spatial-empty-state')).toBeInTheDocument();
      });
    });
  });

  // =========================================================================
  // Target 3: Staged Dirty State Multi-Cell & Rollback Verification
  // =========================================================================
  describe('Target 3: Staged Dirty State Multi-Cell Editing & Rollback Verification', () => {
    const initialRows = [
      { id: 101, name: 'Alice', score: 85.0, geom: null },
      { id: 102, name: 'Bob', score: 90.0, geom: null },
    ];

    it('stages multiple cell modifications on the same row, reverts single cell, and reverts entire row', () => {
      const mockTab: WorkspaceTab = {
        id: 'tab-dirty-test',
        title: 'students',
        type: 'table',
        environment: 'dev',
        isDirty: false,
        data: { tableName: 'students', dialect: 'sqlite' },
      };

      render(
        <WorkspaceProvider>
          <VirtualDataGrid tab={mockTab} initialRows={initialRows} initialColumns={baseColumns} />
        </WorkspaceProvider>
      );

      const nameCell = screen.getByTestId('data-cell-0-name');
      const scoreCell = screen.getByTestId('data-cell-0-score');

      // 1. Edit name cell
      fireEvent.doubleClick(nameCell);
      const nameInput = screen.getByTestId('cell-editor-input');
      fireEvent.change(nameInput, { target: { value: 'Alice Smith' } });
      fireEvent.keyDown(nameInput, { key: 'Enter' });

      // 2. Edit score cell on the SAME row
      fireEvent.doubleClick(scoreCell);
      const scoreInput = screen.getByTestId('cell-editor-input');
      fireEvent.change(scoreInput, { target: { value: '99.5' } });
      fireEvent.keyDown(scoreInput, { key: 'Enter' });

      // Verify BOTH cells are marked dirty with the yellow highlight class
      expect(nameCell).toHaveClass('data-cell-dirty');
      expect(nameCell).toHaveClass('is-dirty');
      expect(scoreCell).toHaveClass('data-cell-dirty');
      expect(scoreCell).toHaveClass('is-dirty');

      // Verify SQL Preview has 2 staged changes in 1 row
      expect(screen.getByTestId('sql-preview-badge')).toHaveTextContent('2 unsaved changes');
      
      // Expand SQL preview drawer to inspect code
      const expandBtn = screen.getByTestId('sql-preview-expand-btn');
      fireEvent.click(expandBtn);

      const sqlPreview = screen.getByTestId('sql-preview-code');
      expect(sqlPreview.textContent).toContain('"name" = \'Alice Smith\'');
      expect(sqlPreview.textContent).toContain('"score" = 99.5');
      expect(sqlPreview.textContent).toContain('WHERE "id" = 101');

      // 3. Rollback single cell: right click nameCell and revert staged changes
      fireEvent.contextMenu(nameCell);
      expect(screen.getByTestId('grid-context-menu')).toBeInTheDocument();
      const revertCellBtn = screen.getByTestId('menu-revert-changes');
      fireEvent.click(revertCellBtn);

      // Verify name reverted to original Alice, and loses dirty state
      expect(nameCell).not.toHaveClass('data-cell-dirty');
      expect(screen.getByText('Alice')).toBeInTheDocument();

      // But scoreCell is STILL dirty with 99.5!
      expect(scoreCell).toHaveClass('data-cell-dirty');
      expect(screen.getByText('99.5')).toBeInTheDocument();
      expect(screen.getByTestId('sql-preview-badge')).toHaveTextContent('1 unsaved change');

      // 4. Rollback entire row: right click scoreCell and revert entire row
      fireEvent.contextMenu(scoreCell);
      const revertRowBtn = screen.getByTestId('menu-revert-row');
      fireEvent.click(revertRowBtn);

      // Verify score reverted to 85, no cells dirty, and SQL preview closes
      expect(scoreCell).not.toHaveClass('data-cell-dirty');
      expect(screen.getByText('85')).toBeInTheDocument();
      expect(screen.queryByTestId('sql-preview-footer')).not.toBeInTheDocument();
    });

    it('persists dirty state indicator on workspace tab when switching between tabs', () => {
      // Test tab switching component harnessing WorkspaceContext
      const TabSwitchHarness: React.FC = () => {
        const { activeTabId, openTab } = useWorkspace();

        return (
          <div>
            <MultiTabBar />
            <button
              data-testid="open-query-tab"
              onClick={() => openTab({ title: 'Query 2', type: 'query', environment: 'dev' })}
            >
              Open Query Tab
            </button>
            <div data-testid="active-tab-id">{activeTabId}</div>
          </div>
        );
      };

      const initialTabs: WorkspaceTab[] = [
        {
          id: 'tab-table-dirty',
          title: 'products',
          type: 'table',
          environment: 'dev',
          isDirty: true, // Initially staged as dirty
          data: { tableName: 'products' },
        },
        {
          id: 'tab-query-1',
          title: 'Query 1',
          type: 'query',
          environment: 'dev',
          isDirty: false,
        },
      ];

      render(
        <WorkspaceProvider initialTabs={initialTabs} initialActiveTabId="tab-table-dirty">
          <TabSwitchHarness />
        </WorkspaceProvider>
      );

      // Verify table tab shows the dirty dot indicator
      const dirtyDot = screen.getByTestId('tab-dirty-tab-table-dirty');
      expect(dirtyDot).toBeInTheDocument();
      expect(dirtyDot).toHaveTextContent('●');

      // Switch to Query 1 tab
      const queryTab = screen.getByTestId('tab-item-tab-query-1');
      fireEvent.click(queryTab);

      expect(screen.getByTestId('active-tab-id')).toHaveTextContent('tab-query-1');

      // Verify the dirty indicator on the products tab is STILL PRESENT!
      const dirtyDotAfterSwitch = screen.getByTestId('tab-dirty-tab-table-dirty');
      expect(dirtyDotAfterSwitch).toBeInTheDocument();
      expect(dirtyDotAfterSwitch).toHaveTextContent('●');

      // Switch back to products tab
      const productsTab = screen.getByTestId('tab-item-tab-table-dirty');
      fireEvent.click(productsTab);

      expect(screen.getByTestId('active-tab-id')).toHaveTextContent('tab-table-dirty');
      expect(screen.getByTestId('tab-dirty-tab-table-dirty')).toBeInTheDocument();
    });
  });

  // =========================================================================
  // Target 4: Context Menu Copy (TSV & CSV RFC 4180 Escaping)
  // =========================================================================
  describe('Target 4: Context Menu Copy TSV & CSV RFC 4180 Escaping', () => {
    it('escapes CSV cells strictly compliant with RFC 4180 (quotes, commas, newlines)', () => {
      const rowWithSpecialChars = {
        id: 1,
        name: 'He said "Welcome, friend!"', // quotes + comma
        score: 'Line 1\nLine 2', // newline
        geom: 'SimpleText',
      };

      render(
        <GridContextMenu
          position={{
            x: 100,
            y: 100,
            rowIndex: 0,
            columnName: 'name',
            cellValue: rowWithSpecialChars.name,
            row: rowWithSpecialChars,
          }}
          onClose={vi.fn()}
          tableName="test_table"
          dialect="sqlite"
          columns={baseColumns}
        />
      );

      // Trigger Copy Row as CSV
      const copyCsvBtn = screen.getByTestId('menu-copy-csv');
      fireEvent.click(copyCsvBtn);

      // RFC 4180 Expectation:
      // - id: 1 -> 1
      // - name: He said "Welcome, friend!" -> "He said ""Welcome, friend!""" (inner quotes doubled, wrapped in quotes)
      // - score: Line 1\nLine 2 -> "Line 1\nLine 2" (wrapped in quotes)
      // - geom: SimpleText -> SimpleText
      const expectedCsv = '1,"He said ""Welcome, friend!""","Line 1\nLine 2",SimpleText';
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expectedCsv);
    });

    it('copies row as TSV with tab delimiters', () => {
      const row = {
        id: 99,
        name: 'John Doe',
        score: 100,
        geom: 'POINT(0 0)',
      };

      render(
        <GridContextMenu
          position={{
            x: 50,
            y: 50,
            rowIndex: 0,
            columnName: 'name',
            cellValue: row.name,
            row,
          }}
          onClose={vi.fn()}
          tableName="users"
          dialect="sqlite"
          columns={baseColumns}
        />
      );

      const copyTsvBtn = screen.getByTestId('menu-copy-tsv');
      fireEvent.click(copyTsvBtn);

      const expectedTsv = '99\tJohn Doe\t100\tPOINT(0 0)';
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expectedTsv);
    });

    it('copies row as TSV even when cell values contain tabs or newlines', () => {
      const row = {
        id: 7,
        name: 'Item\tSubItem',
        score: 'Line1\nLine2',
        geom: null,
      };

      render(
        <GridContextMenu
          position={{
            x: 50,
            y: 50,
            rowIndex: 0,
            columnName: 'name',
            cellValue: row.name,
            row,
          }}
          onClose={vi.fn()}
          tableName="items"
          dialect="sqlite"
          columns={baseColumns}
        />
      );

      const copyTsvBtn = screen.getByTestId('menu-copy-tsv');
      fireEvent.click(copyTsvBtn);

      const expectedTsv = '7\tItem\tSubItem\tLine1\nLine2\t';
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expectedTsv);
    });

    it('escapes complex RFC 4180 quotes including multiple consecutive quotes and CRLF', () => {
      const row = {
        id: 8,
        name: 'Say ""Hello"" to world',
        score: 'Windows\r\nCRLF',
        geom: 'Value, with, multiple, commas',
      };

      render(
        <GridContextMenu
          position={{
            x: 50,
            y: 50,
            rowIndex: 0,
            columnName: 'name',
            cellValue: row.name,
            row,
          }}
          onClose={vi.fn()}
          tableName="records"
          dialect="sqlite"
          columns={baseColumns}
        />
      );

      const copyCsvBtn = screen.getByTestId('menu-copy-csv');
      fireEvent.click(copyCsvBtn);

      // Say ""Hello"" to world -> "Say """"Hello"""" to world"
      // Windows\r\nCRLF -> "Windows\r\nCRLF"
      // Value, with, multiple, commas -> "Value, with, multiple, commas"
      const expectedCsv = '8,"Say """"Hello"""" to world","Windows\r\nCRLF","Value, with, multiple, commas"';
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expectedCsv);
    });

    it('generates INSERT INTO SQL statements with single-quote escaping for dialect compatibility', () => {
      const row = {
        id: 42,
        name: "O'Connor & Sons", // single quote in SQL value
        score: 88.5,
        geom: null,
      };

      render(
        <GridContextMenu
          position={{
            x: 50,
            y: 50,
            rowIndex: 0,
            columnName: 'name',
            cellValue: row.name,
            row,
          }}
          onClose={vi.fn()}
          tableName="customers"
          dialect="sqlite"
          columns={baseColumns}
        />
      );

      const copyInsertBtn = screen.getByTestId('menu-copy-insert');
      fireEvent.click(copyInsertBtn);

      // Single quote in SQL must be escaped as ''
      const expectedSql = 'INSERT INTO "customers" ("id", "name", "score", "geom") VALUES (42, \'O\'\'Connor & Sons\', 88.5, NULL);';
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expectedSql);
    });
  });
});
