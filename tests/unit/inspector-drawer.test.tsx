import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { InspectorDrawer } from '../../src/renderer/components/grid/InspectorDrawer';
import type { TableColumnMeta, ColumnStatSummary } from '../../src/shared/types/table';

describe('Unit: InspectorDrawer Component Suite', () => {
  beforeEach(() => {
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  const mockColumn: TableColumnMeta = {
    name: 'metadata',
    type: 'JSON',
    nullable: true,
    isPrimaryKey: false,
  };

  const renderDrawer = (props: Partial<React.ComponentProps<typeof InspectorDrawer>> = {}) => {
    const defaultProps = {
      isOpen: true,
      onClose: vi.fn(),
      selectedCell: {
        rowIndex: 0,
        column: mockColumn,
        value: '{"title": "Test Item", "count": 42}',
      },
      totalRows: 1000,
      columnStats: {
        nullCount: 50,
        nullPercentage: 5,
        uniqueCount: 850,
        min: 1,
        max: 99,
        sum: 42000,
        avg: 44.2,
      } as ColumnStatSummary,
      ...props,
    };
    return render(<InspectorDrawer {...defaultProps} />);
  };

  describe('Drawer Open / Close & Header', () => {
    it('renders drawer header and triggers onClose when close button clicked', () => {
      const onClose = vi.fn();
      renderDrawer({ onClose });

      expect(screen.getByTestId('inspector-drawer')).toBeInTheDocument();
      expect(screen.getByText('Inspector')).toBeInTheDocument();
      expect(screen.getByText('[metadata : row 1]')).toBeInTheDocument();

      const closeBtn = screen.getByTestId('inspector-close-btn');
      fireEvent.click(closeBtn);
      expect(onClose).toHaveBeenCalled();
    });

    it('returns null when isOpen is false', () => {
      const { container } = renderDrawer({ isOpen: false });
      expect(container.firstChild).toBeNull();
    });
  });

  describe('Tab 1: Long Text Viewer & Byte Counter', () => {
    it('displays full text, counts characters, lines, and calculates UTF-8 bytes via TextEncoder', () => {
      const thaiText = 'สวัสดีชาวโลก UnwallDB 2026'; // Multi-byte UTF-8 string
      renderDrawer({
        selectedCell: {
          rowIndex: 0,
          column: { name: 'description', type: 'TEXT', nullable: true, isPrimaryKey: false },
          value: thaiText,
        },
      });

      // Switch to text tab (default is text)
      const textTabBtn = screen.getByTestId('inspector-tab-text');
      fireEvent.click(textTabBtn);

      const textarea = screen.getByTestId('inspector-text-content') as HTMLTextAreaElement;
      expect(textarea.value).toBe(thaiText);

      // Verify TextEncoder byte size calculation:
      // In JS, thaiText.length = 24 chars, but in UTF-8 each Thai char is 3 bytes => 46 bytes!
      const expectedBytes = new TextEncoder().encode(thaiText).length;
      expect(expectedBytes).toBeGreaterThan(thaiText.length);

      const statsFooter = screen.getByTestId('inspector-text-stats');
      expect(statsFooter).toHaveTextContent(`${expectedBytes} bytes`);
      expect(statsFooter).toHaveTextContent(`${thaiText.length} chars`);

      // Toggle Word Wrap
      const wrapToggle = screen.getByTestId('inspector-word-wrap-toggle');
      expect(textarea).toHaveClass('wrap');
      fireEvent.click(wrapToggle);
      expect(textarea).toHaveClass('nowrap');

      // Copy text button
      const copyBtn = screen.getByTestId('inspector-copy-text-btn');
      fireEvent.click(copyBtn);
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(thaiText);
    });
  });

  describe('Tab 2: Formatted JSON Viewer', () => {
    it('parses and pretty-prints valid JSON with 2-space indentation', () => {
      renderDrawer({
        selectedCell: {
          rowIndex: 0,
          column: mockColumn,
          value: '{"user": "alice", "active": true, "roles": ["admin", "editor"]}',
        },
      });

      const jsonTabBtn = screen.getByTestId('inspector-tab-json');
      fireEvent.click(jsonTabBtn);

      expect(screen.getByText('Valid JSON')).toBeInTheDocument();
      const jsonPre = screen.getByTestId('inspector-json-content');
      expect(jsonPre.textContent).toContain('  "user": "alice"');
      expect(jsonPre.textContent).toContain('  "roles": [');

      const copyJsonBtn = screen.getByTestId('inspector-copy-json-btn');
      fireEvent.click(copyJsonBtn);
      expect(navigator.clipboard.writeText).toHaveBeenCalled();
    });

    it('safely renders malformed JSON with warning banner without crashing', () => {
      renderDrawer({
        selectedCell: {
          rowIndex: 0,
          column: mockColumn,
          value: '{ malformed_json: true, missing_quotes }',
        },
      });

      const jsonTabBtn = screen.getByTestId('inspector-tab-json');
      fireEvent.click(jsonTabBtn);

      expect(screen.getByTestId('json-error-banner')).toBeInTheDocument();
      expect(screen.getByText('Plain Text / Invalid JSON')).toBeInTheDocument();
      expect(screen.getByTestId('inspector-json-content').textContent).toContain('malformed_json');
    });
  });

  describe('Tab 3: Spatial WKT Vector Preview', () => {
    it('parses POINT geometry and renders SVG circle with crosshairs', () => {
      renderDrawer({
        selectedCell: {
          rowIndex: 0,
          column: { name: 'location', type: 'GEOMETRY', nullable: true, isPrimaryKey: false },
          value: 'POINT(100.5 13.75)',
        },
      });

      const spatialTabBtn = screen.getByTestId('inspector-tab-spatial');
      fireEvent.click(spatialTabBtn);

      expect(screen.getByTestId('spatial-preview-container')).toBeInTheDocument();
      expect(screen.getByText('POINT')).toBeInTheDocument();
      expect(screen.getByTestId('wkt-svg-element')).toBeInTheDocument();
      expect(screen.getByTestId('wkt-point-circle')).toBeInTheDocument();
      expect(screen.getByTestId('spatial-bounds-footer')).toHaveTextContent('X: [100.5, 100.5]');
    });

    it('parses LINESTRING geometry and renders SVG polyline', () => {
      renderDrawer({
        selectedCell: {
          rowIndex: 0,
          column: { name: 'route', type: 'GEOMETRY', nullable: true, isPrimaryKey: false },
          value: 'LINESTRING(0 0, 10 15, 20 5)',
        },
      });

      const spatialTabBtn = screen.getByTestId('inspector-tab-spatial');
      fireEvent.click(spatialTabBtn);

      expect(screen.getByText('LINESTRING')).toBeInTheDocument();
      expect(screen.getByTestId('wkt-linestring-poly')).toBeInTheDocument();
      expect(screen.getByTestId('spatial-bounds-footer')).toHaveTextContent('X: [0, 20]');
    });

    it('parses POLYGON geometry and renders SVG polygon shape', () => {
      renderDrawer({
        selectedCell: {
          rowIndex: 0,
          column: { name: 'boundary', type: 'GEOMETRY', nullable: true, isPrimaryKey: false },
          value: 'POLYGON((0 0, 20 0, 20 20, 0 20, 0 0))',
        },
      });

      const spatialTabBtn = screen.getByTestId('inspector-tab-spatial');
      fireEvent.click(spatialTabBtn);

      expect(screen.getByText('POLYGON')).toBeInTheDocument();
      expect(screen.getByTestId('wkt-polygon-shape')).toBeInTheDocument();
    });

    it('displays empty state when cell does not contain WKT geometry', () => {
      renderDrawer({
        selectedCell: {
          rowIndex: 0,
          column: { name: 'title', type: 'TEXT', nullable: true, isPrimaryKey: false },
          value: 'Plain string without geometry',
        },
      });

      const spatialTabBtn = screen.getByTestId('inspector-tab-spatial');
      fireEvent.click(spatialTabBtn);

      expect(screen.getByTestId('spatial-empty-state')).toBeInTheDocument();
    });
  });

  describe('Tab 4: Column Profiling Statistics', () => {
    it('renders column profiling metrics accurately', () => {
      renderDrawer();

      const statsTabBtn = screen.getByTestId('inspector-tab-stats');
      fireEvent.click(statsTabBtn);

      expect(screen.getByTestId('inspector-stats-content')).toBeInTheDocument();
      expect(screen.getByText('1,000')).toBeInTheDocument(); // total rows
      expect(screen.getByText('50 (5%)')).toBeInTheDocument(); // null count & percentage
      expect(screen.getByText('850')).toBeInTheDocument(); // unique count
      expect(screen.getByText('1')).toBeInTheDocument(); // min
      expect(screen.getByText('99')).toBeInTheDocument(); // max
      expect(screen.getByText('42,000')).toBeInTheDocument(); // sum
      expect(screen.getByText('44.20')).toBeInTheDocument(); // avg
    });
  });
});
