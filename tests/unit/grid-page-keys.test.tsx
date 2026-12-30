import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';

describe('Grid Page Up / Page Down / Ctrl+Home / Ctrl+End', () => {
  // jsdom has no layout: a 330px grid shows 10 rows of 32px, so a page moves 9
  const original = (Element.prototype as any).scrollTo;
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, value: 51 * 32 });
    (Element.prototype as any).scrollTo = function (opts: ScrollToOptions) {
      this.scrollTop = opts.top ?? this.scrollTop;
      this.dispatchEvent(new Event('scroll'));
    };
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 330 });
    }
  });
  afterAll(() => {
    (Element.prototype as any).scrollTo = original;
  });
  afterEach(() => vi.restoreAllMocks());

  it('moves the selected cell a screenful, or to the first and last row', async () => {
    vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockResolvedValue({
      rows: Array.from({ length: 50 }, (_, i) => ({ id: i + 1, name: `n${i + 1}` })),
      columns: [
        { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
        { name: 'name', type: 'TEXT', nullable: true, isPrimaryKey: false },
      ],
      primaryKeys: ['id'],
      totalRowCount: 50,
      page: 1,
      limit: 1000,
      executionTimeMs: 1,
    });
    await act(async () => {
      render(
        <WorkspaceProvider>
          <VirtualDataGrid tab={{ id: 't1', title: 'users', type: 'table', data: { tableName: 'users', dialect: 'mysql' } } as any} />
        </WorkspaceProvider>
      );
    });
    const grid = screen.getByTestId('virtual-grid-container');
    const selectedRow = () => document.querySelector('.data-cell.is-selected')?.getAttribute('data-testid');

    fireEvent.keyDown(grid, { key: 'ArrowRight' }); // selects row 0, column id
    fireEvent.keyDown(grid, { key: 'ArrowRight' }); // column name
    fireEvent.keyDown(grid, { key: 'PageDown' });
    expect(selectedRow()).toBe('data-cell-9-name');
    fireEvent.keyDown(grid, { key: 'PageUp' });
    expect(selectedRow()).toBe('data-cell-0-name');
    fireEvent.keyDown(grid, { key: 'End', ctrlKey: true });
    await waitFor(() => expect(selectedRow()).toBe('data-cell-49-name'));
    fireEvent.keyDown(grid, { key: 'Home', ctrlKey: true });
    expect(selectedRow()).toBe('data-cell-0-name');
  });
});
