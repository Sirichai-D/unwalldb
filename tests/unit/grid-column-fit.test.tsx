import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { QueryResultPane } from '../../src/renderer/components/query/QueryResultPane';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';
import type { TableColumnMeta } from '../../src/shared/types/table';
import type { QueryExecutionResponse } from '../../src/shared/types/query';

// jsdom has no canvas, so text measures 7px a character

const columns: TableColumnMeta[] = [
  { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
  { name: 'name', type: 'TEXT', nullable: false, isPrimaryKey: false },
  { name: 'note', type: 'TEXT', nullable: true, isPrimaryKey: false },
];
const rows = [
  { id: 1, name: 'A'.repeat(40), note: 'x'.repeat(300) },
  { id: 2, name: 'Bob', note: null },
];
const tab: WorkspaceTab = {
  id: 'tab-fit',
  title: 'users',
  type: 'table',
  environment: 'dev',
  isDirty: false,
  data: { tableName: 'users', dialect: 'sqlite' },
};

const renderGrid = () =>
  render(
    <WorkspaceProvider>
      <VirtualDataGrid tab={tab} initialRows={rows} initialColumns={columns} />
    </WorkspaceProvider>
  );

const drag = (handle: HTMLElement, from: number, to: number) => {
  fireEvent.mouseDown(handle, { clientX: from });
  fireEvent.mouseMove(window, { clientX: to });
  fireEvent.mouseUp(window, { clientX: to });
};

describe('Table grid column edges', () => {
  it('a drag that ends on the header resizes and does not sort', () => {
    renderGrid();
    const header = screen.getByTestId('grid-header-name');
    expect(header.style.width).toBe('160px');
    drag(screen.getByTestId('col-resize-name'), 100, 150);
    // the browser sends the click to the header the mouse was released on
    fireEvent.click(header);
    expect(header.style.width).toBe('210px');
    expect(screen.queryByTestId('sort-icon-name')).not.toBeInTheDocument();
    // a later click on the header still sorts
    fireEvent.click(header);
    expect(screen.getByTestId('sort-icon-name')).toBeInTheDocument();
  });

  it('a click on the edge, or a move under 3px, neither sorts nor resizes', () => {
    renderGrid();
    const header = screen.getByTestId('grid-header-name');
    const handle = screen.getByTestId('col-resize-name');
    drag(handle, 100, 102);
    fireEvent.click(handle);
    expect(header.style.width).toBe('160px');
    expect(screen.queryByTestId('sort-icon-name')).not.toBeInTheDocument();
  });

  it('double-clicking an edge fits that column to its longest value, at most 450px', () => {
    renderGrid();
    fireEvent.doubleClick(screen.getByTestId('col-resize-name'));
    expect(screen.getByTestId('grid-header-name').style.width).toBe(`${40 * 7 + 20}px`);
    expect(screen.queryByTestId('sort-icon-name')).not.toBeInTheDocument();
    fireEvent.doubleClick(screen.getByTestId('col-resize-note'));
    expect(screen.getByTestId('grid-header-note').style.width).toBe('450px');
  });

  it('double-clicking # fits every column', () => {
    renderGrid();
    fireEvent.doubleClick(screen.getByTestId('grid-header-gutter'));
    expect(screen.getByTestId('grid-header-name').style.width).toBe('300px');
    expect(screen.getByTestId('grid-header-note').style.width).toBe('450px');
    // "id" is short: its header and key icon decide, above the 60px floor
    expect(screen.getByTestId('grid-header-id').style.width).toBe(`${2 * 7 + 8 + 14 + 22 + 8 + 15}px`);
  });

  it('numbers the sorted columns when more than one sorts', () => {
    renderGrid();
    fireEvent.click(screen.getByTestId('grid-header-name'));
    fireEvent.click(screen.getByTestId('grid-header-id'), { shiftKey: true });
    expect(screen.getByTestId('sort-icon-name')).toHaveTextContent('1');
    expect(screen.getByTestId('sort-icon-id')).toHaveTextContent('2');
  });
});

describe('Query result column edges', () => {
  const response: QueryExecutionResponse = {
    success: true,
    queryId: 'q1',
    totalExecutionTimeMs: 1,
    results: [
      {
        statementIndex: 0,
        sql: 'select',
        columns: [{ name: 'name' }, { name: 'n' }],
        rows: [{ name: 'A'.repeat(40), n: 1 }],
        executionTimeMs: 1,
      },
    ],
  };

  const headerOf = (name: string) =>
    screen.getByTestId(`result-col-resize-${name}`).parentElement as HTMLElement;

  it('drags and double-click fits a result column, and # fits them all', () => {
    render(<QueryResultPane response={response} />);
    drag(screen.getByTestId('result-col-resize-name'), 100, 150);
    expect(headerOf('name').style.flex).toBe('0 0 210px');
    expect(screen.getByTestId('result-cell-0-0').style.flex).toBe('0 0 210px');

    fireEvent.doubleClick(screen.getByTestId('result-col-resize-name'));
    expect(headerOf('name').style.flex).toBe(`0 0 ${40 * 7 + 24}px`);

    fireEvent.doubleClick(screen.getByTestId('result-header-gutter'));
    expect(headerOf('n').style.flex).toBe('0 0 60px');
  });
});
