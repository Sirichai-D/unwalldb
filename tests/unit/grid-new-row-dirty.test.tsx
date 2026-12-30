import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useEffect } from 'react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider, useWorkspace } from '../../src/renderer/contexts/WorkspaceContext';

// The real tab list, so the dirty mark and the close prompt are the app's own
const Harness = () => {
  const { tabs, openTab, requestCloseTab } = useWorkspace();
  useEffect(() => {
    openTab({ id: 't1', title: 'users', type: 'table', data: { tableName: 'users', dialect: 'mysql' } });
  }, []);
  const tab = tabs.find((t) => t.id === 't1'); // the provider starts with a query tab
  if (!tab) return null;
  return (
    <>
      <span data-testid="tab-dirty">{String(tab.isDirty)}</span>
      <button data-testid="close-tab" onClick={() => void requestCloseTab('t1')} />
      <VirtualDataGrid tab={tab} />
    </>
  );
};

describe('A newly added row counts as an unsaved change', () => {
  // jsdom has no layout; the virtualizer needs a height to render rows
  beforeAll(() => {
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  const addRow = async () => {
    vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockResolvedValue({
      rows: [{ id: 1, name: 'Alice' }],
      columns: [
        { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
        { name: 'name', type: 'TEXT', nullable: true, isPrimaryKey: false },
      ],
      primaryKeys: ['id'],
      totalRowCount: 1,
      page: 1,
      limit: 100,
      executionTimeMs: 1,
    });
    await act(async () => {
      render(
        <WorkspaceProvider>
          <Harness />
        </WorkspaceProvider>
      );
    });
    fireEvent.click(screen.getByTestId('grid-add-row-btn'));
    return screen.getByTestId('cell-editor-input');
  };

  it('marks the tab and asks before closing, even with nothing typed', async () => {
    fireEvent.keyDown(await addRow(), { key: 'Escape' });
    expect(screen.getByTestId('tab-dirty')).toHaveTextContent('true');
    expect(screen.getByTestId('sql-preview-badge')).toHaveTextContent('1 unsaved change');
    fireEvent.click(screen.getByTestId('close-tab'));
    expect(screen.getByTestId('unsaved-changes-dialog')).toHaveTextContent('users');
  });

  it('stays an insert after typing a value', async () => {
    const input = await addRow();
    fireEvent.change(input, { target: { value: 'Zed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('sql-preview-badge')).toHaveTextContent('1 unsaved change');
    expect(screen.getByTestId('sql-preview-footer')).toHaveTextContent('1 added');
    expect(screen.getByTestId('tab-dirty')).toHaveTextContent('true');
  });
});
