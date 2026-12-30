import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';

describe('Add Row scrolls the grid to the new row', () => {
  const original = (Element.prototype as any).scrollTo;
  // jsdom has no layout: give the grid a height and let scrollTo move it like a browser does
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, value: 201 * 32 });
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
    }
    (Element.prototype as any).scrollTo = function (opts: ScrollToOptions) {
      this.scrollTop = opts.top ?? this.scrollTop;
      this.dispatchEvent(new Event('scroll'));
    };
  });
  afterAll(() => {
    (Element.prototype as any).scrollTo = original;
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows the new row and its editor at the bottom of a long page', async () => {
    vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockResolvedValue({
      rows: Array.from({ length: 200 }, (_, i) => ({ id: i + 1, name: `n${i + 1}` })),
      columns: [
        { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
        { name: 'name', type: 'TEXT', nullable: true, isPrimaryKey: false },
      ],
      primaryKeys: ['id'],
      totalRowCount: 200,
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
    expect(screen.queryByTestId('data-cell-199-name')).toBeNull(); // far below the visible rows
    fireEvent.click(screen.getByTestId('grid-add-row-btn'));
    await waitFor(() => expect(screen.getByTestId('cell-editor-input')).toBeInTheDocument());
  });
});
