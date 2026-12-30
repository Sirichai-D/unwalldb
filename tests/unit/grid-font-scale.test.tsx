import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import type { WorkspaceTab } from '../../src/shared/types/workspace';

const tab = (id: string): WorkspaceTab => ({
  id,
  title: 'users',
  type: 'table',
  environment: 'dev',
  isDirty: false,
  sessionId: 's1',
  database: 'shop',
  data: { tableName: 'users', dialect: 'mysql' },
});

describe('Data Grid font size', () => {
  beforeAll(() => {
    for (const prop of ['clientHeight', 'offsetHeight']) {
      Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 800 });
    }
  });
  beforeEach(() => {
    localStorage.removeItem('unwalldb:grid-font-scale');
    vi.spyOn(window.unwalldbApi.table, 'queryTableData').mockImplementation(async () => ({
      rows: [{ id: 1 }, { id: 2 }],
      columns: [{ name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true }],
      primaryKeys: ['id'],
      totalRowCount: 2,
      page: 1,
      limit: 100,
      executionTimeMs: 1,
    }));
  });
  afterEach(() => vi.restoreAllMocks());

  const mount = async (ids = ['t1']) => {
    render(
      <WorkspaceProvider>
        {ids.map((id) => (
          <VirtualDataGrid key={id} tab={tab(id)} />
        ))}
      </WorkspaceProvider>
    );
    await act(async () => {});
  };
  const rowHeight = (el: HTMLElement) => el.closest('.virtual-grid-row') as HTMLElement;

  it('starts at 100% with 32px rows', async () => {
    await mount();
    expect(screen.getByTestId('grid-font-scale')).toHaveTextContent('100%');
    expect(screen.getByTestId('virtual-data-grid').style.getPropertyValue('--grid-scale')).toBe('1');
    expect(rowHeight(screen.getByTestId('data-cell-0-id')).style.height).toBe('32px');
  });

  it('A− shrinks text and rows in 10% steps down to 80%, then stops', async () => {
    await mount();
    fireEvent.click(screen.getByTestId('grid-font-smaller'));
    expect(screen.getByTestId('grid-font-scale')).toHaveTextContent('90%');
    expect(rowHeight(screen.getByTestId('data-cell-0-id')).style.height).toBe('29px');
    fireEvent.click(screen.getByTestId('grid-font-smaller'));
    expect(screen.getByTestId('grid-font-scale')).toHaveTextContent('80%');
    expect(screen.getByTestId('virtual-data-grid').style.getPropertyValue('--grid-scale')).toBe('0.8');
    expect(rowHeight(screen.getByTestId('data-cell-0-id')).style.height).toBe('26px');
    expect(screen.getByTestId('grid-font-smaller')).toBeDisabled();
  });

  it('A+ grows up to 120%; the percentage resets to 100%', async () => {
    await mount();
    fireEvent.click(screen.getByTestId('grid-font-larger'));
    fireEvent.click(screen.getByTestId('grid-font-larger'));
    expect(screen.getByTestId('grid-font-scale')).toHaveTextContent('120%');
    expect(screen.getByTestId('grid-font-larger')).toBeDisabled();
    fireEvent.click(screen.getByTestId('grid-font-scale'));
    expect(screen.getByTestId('grid-font-scale')).toHaveTextContent('100%');
  });

  it('remembers the size and applies it to every open grid', async () => {
    await mount(['t1', 't2']);
    fireEvent.click(screen.getAllByTestId('grid-font-smaller')[0]);
    expect(localStorage.getItem('unwalldb:grid-font-scale')).toBe('90');
    for (const label of screen.getAllByTestId('grid-font-scale')) expect(label).toHaveTextContent('90%');
  });

  it('opens at the remembered size and ignores a bad value', async () => {
    localStorage.setItem('unwalldb:grid-font-scale', '80');
    await mount();
    expect(screen.getByTestId('grid-font-scale')).toHaveTextContent('80%');
  });

  it('ignores a stored value outside 80–120', async () => {
    localStorage.setItem('unwalldb:grid-font-scale', '300');
    await mount();
    expect(screen.getByTestId('grid-font-scale')).toHaveTextContent('100%');
  });
});
