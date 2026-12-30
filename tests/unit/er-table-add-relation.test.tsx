/** ER Model: each table has an Add Relationship button, before Edit, that starts the form from that table */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';
import type { ERDiagramNode } from '../../src/shared/types/phase6';

const node = (tableName: string, x: number, cols: Array<[string, boolean]>): ERDiagramNode => ({
  tableName,
  x,
  y: 20,
  width: 210,
  height: 80,
  columns: cols.map(([name, fk]) => ({ name, type: 'INTEGER', isPrimaryKey: name === 'id', isForeignKey: fk, nullable: false })),
});
const table = (name: string) => [...document.querySelectorAll<HTMLElement>('.p6-er-node')].find((n) => n.textContent?.startsWith(name));
const value = (id: string) => (screen.getByTestId(id) as HTMLInputElement | HTMLSelectElement).value;

async function open(nodes: ERDiagramNode[]) {
  window.confirm = () => true;
  render(<SyncAndModelingModal isOpen sessionId="sess-1" database="main" dialect="postgres" initialTab="er" mode="model" onClose={() => {}} />);
  await waitFor(() => expect(table('start')).toBeTruthy());
  await act(async () => {
    fireEvent.change(screen.getByTestId('input-er-load-model-file'), {
      target: { files: [{ name: 'm.craftmodel', text: async () => JSON.stringify({ nodes, edges: [], zones: [] }) }] },
    });
  });
}

beforeEach(() => {
  const api = (window as any).unwalldbApi;
  (window as any).unwalldbApi = {
    ...api,
    table: { ...api.table, listObjects: async () => [{ name: 'start', kind: 'table' }] },
    phase6: {
      ...api.phase6,
      buildERDiagram: async () => ({ success: true, database: 'main', dialect: 'postgres', nodes: [node('start', 0, [['id', false]])], edges: [], ddlScript: '', executionTimeMs: 1 }),
    },
  };
});
afterEach(() => vi.restoreAllMocks());

describe("ER Model: a table's Add Relationship button", () => {
  it('sits before Edit and opens the form from that table, on its FK column, to another table', async () => {
    await open([node('users', 20, [['id', false]]), node('orders', 400, [['id', false], ['user_id', true]])]);
    const buttons = [...table('orders')!.querySelectorAll('.p6-er-node-header button')].map((b) => b.getAttribute('data-testid'));
    expect(buttons.slice(0, 2)).toEqual(['btn-er-add-relation-orders', 'btn-er-edit-table-orders']);

    fireEvent.click(screen.getByTestId('btn-er-add-relation-orders'));
    expect(screen.getByTestId('er-add-rel-form')).toBeInTheDocument();
    expect(value('select-er-rel-source-table')).toBe('orders');
    expect(value('input-er-rel-source-col')).toBe('user_id');
    expect(value('select-er-rel-target-table-0')).toBe('users');

    // another table's button starts the open form afresh, from that table
    fireEvent.click(screen.getByTestId('btn-er-add-relation-users'));
    expect(value('select-er-rel-source-table')).toBe('users');
    expect(value('input-er-rel-source-col')).toBe('id');
    expect(value('select-er-rel-target-table-0')).toBe('orders');
  });

  it('is disabled while the diagram has one table', async () => {
    await open([node('users', 20, [['id', false]])]);
    expect(screen.getByTestId('btn-er-add-relation-users')).toBeDisabled();
  });
});
