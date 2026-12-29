import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { VirtualDataGrid } from '../../src/renderer/components/grid/VirtualDataGrid';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';

const columns = [
  { name: 'id', type: 'INTEGER', nullable: false, isPrimaryKey: true },
  { name: 'payload', type: 'BLOB', nullable: true, isPrimaryKey: false },
];
const tab = { id: 't', title: 'b', type: 'table', isDirty: false, data: { tableName: 'b', dialect: 'sqlite' } } as any;

// ids in the order the grid shows them after sorting on payload
const sortedIds = (values: unknown[], clicks: number) => {
  cleanup();
  const rows = values.map((payload, i) => ({ id: i + 1, payload }));
  render(
    <WorkspaceProvider>
      <VirtualDataGrid tab={tab} initialRows={rows} initialColumns={columns} />
    </WorkspaceProvider>
  );
  for (let i = 0; i < clicks; i++) fireEvent.click(screen.getByTestId('grid-header-payload'));
  return rows.map((_, i) => Number(screen.getByTestId(`data-cell-${i}-id`).textContent));
};

describe('binary column sort', () => {
  // jsdom has no layout; give the virtualizer a viewport to render rows into
  const sizes = ['clientHeight', 'offsetHeight'] as const;
  const originals = sizes.map((name) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
  beforeAll(() => {
    for (const name of sizes) Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: 800 });
  });
  afterAll(() => {
    sizes.forEach((name, i) => originals[i] && Object.defineProperty(HTMLElement.prototype, name, originals[i]!));
  });

  it('orders typed arrays by byte value', () => {
    const values = [new Uint8Array([10]), new Uint8Array([9]), new Uint8Array([171]), new Uint8Array([9, 0])];
    expect(sortedIds(values, 1)).toEqual([2, 4, 1, 3]);
    expect(sortedIds(values, 2)).toEqual([3, 1, 4, 2]);
  });

  it('orders serialised Buffers by byte value, shorter prefix first', () => {
    const buf = (...data: number[]) => ({ type: 'Buffer', data });
    const values = [buf(255), buf(1, 0), buf(1), buf()];
    expect(sortedIds(values, 1)).toEqual([4, 3, 2, 1]);
    expect(sortedIds(values, 2)).toEqual([1, 2, 3, 4]);
  });
});
