/** ER Model: relationships are listed in a side panel; a double-click on a row or on the line edits one */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';
import { FluentTooltipHost } from '../../src/renderer/components/common/FluentTooltipHost';
import type { ERDiagramEdge, ERDiagramNode } from '../../src/shared/types/phase6';

const node = (tableName: string, x: number, cols: Array<[string, boolean]>): ERDiagramNode => ({
  tableName,
  x,
  y: 20,
  width: 210,
  height: 80,
  columns: cols.map(([name, fk]) => ({ name, type: 'INTEGER', isPrimaryKey: name === 'id', isForeignKey: fk, nullable: false })),
});
const edge: ERDiagramEdge = {
  id: 'e1',
  constraintName: 'fk_orders_users_user_id',
  sourceTable: 'orders',
  sourceColumn: 'user_id',
  targetTable: 'users',
  targetColumn: 'id',
  relationType: '1:N',
};
const nodes = () => [
  node('users', 20, [['id', false]]),
  node('orders', 400, [['id', false], ['user_id', true], ['buyer_id', false]]),
  node('shops', 800, [['id', false]]),
];
const table = (name: string) => [...document.querySelectorAll<HTMLElement>('.p6-er-node')].find((n) => n.textContent?.startsWith(name));
const value = (id: string) => (screen.getByTestId(id) as HTMLInputElement | HTMLSelectElement).value;
const fk = (tbl: string, col: string) =>
  [...table(tbl)!.querySelectorAll('.p6-er-node-col')].some((c) => c.textContent?.includes(col) && c.textContent.includes('FK'));

async function open(edges: ERDiagramEdge[] = [edge]) {
  window.confirm = () => true;
  render(
    <>
      <SyncAndModelingModal isOpen sessionId="sess-1" database="main" dialect="postgres" initialTab="er" mode="model" onClose={() => {}} />
      <FluentTooltipHost />
    </>
  );
  await waitFor(() => expect(table('start')).toBeTruthy());
  await act(async () => {
    fireEvent.change(screen.getByTestId('input-er-load-model-file'), {
      target: { files: [{ name: 'm.craftmodel', text: async () => JSON.stringify({ nodes: nodes(), edges, zones: [] }) }] },
    });
  });
}

beforeEach(() => {
  localStorage.removeItem('unwalldb:er-rel-panel');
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

describe('ER Model: the relationships panel', () => {
  it('is open at first, lists each relationship, and folds away, remembered', async () => {
    await open();
    expect(screen.getByTestId('er-rel-panel')).toBeInTheDocument();
    expect(screen.getByTestId('er-rel-row-e1')).toHaveTextContent('orders.user_id → users.id (1:N)');
    expect(screen.queryByTestId('er-relationships-bar')).toBeNull();

    // the panel folds from its own header, not from the toolbar
    expect(screen.getByTestId('er-rel-panel')).toContainElement(screen.getByTestId('btn-er-hide-rel-panel'));
    fireEvent.click(screen.getByTestId('btn-er-hide-rel-panel'));
    expect(screen.queryByTestId('er-rel-panel')).toBeNull();
    expect(localStorage.getItem('unwalldb:er-rel-panel')).toBe('false');

    // folded, a thin strip on the right shows how many there are and opens it again
    expect(screen.getByTestId('er-rel-strip')).toHaveTextContent('1');
    fireEvent.click(screen.getByTestId('btn-er-show-rel-panel'));
    expect(screen.getByTestId('er-rel-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('er-rel-strip')).toBeNull();
    expect(localStorage.getItem('unwalldb:er-rel-panel')).toBe('true');
  });

  it("a line's popup is the app's own, not the system's", async () => {
    await open();
    const hit = screen.getByTestId('er-edge-hit-e1');
    expect(hit.querySelector('title')).toBeNull();
    fireEvent.mouseOver(hit, { clientX: 300, clientY: 200 });
    const bubble = screen.getByTestId('fluent-tooltip-bubble');
    expect(bubble).toHaveTextContent('orders.user_id → users.id (1:N)');
    // beside the mouse, not under the box the whole curve takes
    expect(bubble.style.left).toBe('300px');
    expect(bubble.style.top).toBe('218px');
    fireEvent.mouseOut(hit);
    expect(screen.queryByTestId('fluent-tooltip-bubble')).toBeNull();
  });

  it("a row's × removes the relationship", async () => {
    await open();
    fireEvent.click(screen.getByTestId('btn-er-rel-remove-e1'));
    expect(screen.queryByTestId('er-rel-row-e1')).toBeNull();
  });

  it('a click on a row highlights its line', async () => {
    await open();
    fireEvent.click(screen.getByTestId('er-rel-row-e1'));
    expect(screen.getByTestId('er-edge-line-e1')).toHaveClass('p6-er-edge-selected');
  });

  it('a double-click on a row opens the form filled in, and Save changes the relationship in place', async () => {
    await open();
    fireEvent.doubleClick(screen.getByTestId('er-rel-row-e1'));
    expect(value('select-er-rel-source-table')).toBe('orders');
    expect(value('input-er-rel-source-col')).toBe('user_id');
    expect(value('select-er-rel-target-table-0')).toBe('users');
    expect(screen.queryByTestId('btn-er-add-target-row')).toBeNull();

    fireEvent.change(screen.getByTestId('input-er-rel-source-col'), { target: { value: 'buyer_id' } });
    fireEvent.click(screen.getByTestId('btn-er-confirm-edit-rel'));

    expect(screen.queryByTestId('er-add-rel-form')).toBeNull();
    expect(screen.getByTestId('er-rel-row-e1')).toHaveTextContent('orders.buyer_id → users.id (1:N)');
    // the FK mark moves with the relationship
    expect(fk('orders', 'buyer_id')).toBe(true);
    expect(fk('orders', 'user_id')).toBe(false);

    // one undo takes the edit back
    fireEvent.click(screen.getByTestId('btn-er-undo'));
    expect(screen.getByTestId('er-rel-row-e1')).toHaveTextContent('orders.user_id → users.id (1:N)');
  });

  it('a double-click on the line opens the same form', async () => {
    await open();
    fireEvent.doubleClick(screen.getByTestId('er-edge-hit-e1'));
    expect(screen.getByTestId('btn-er-confirm-edit-rel')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('select-er-rel-target-table-0'), { target: { value: 'shops' } });
    fireEvent.click(screen.getByTestId('btn-er-confirm-edit-rel'));
    expect(screen.getByTestId('er-rel-row-e1')).toHaveTextContent('orders.user_id → shops.id (1:N)');
  });

  it('Add Relationship after an edit starts a new one, not the edit', async () => {
    await open();
    fireEvent.doubleClick(screen.getByTestId('er-rel-row-e1'));
    fireEvent.click(screen.getByTestId('btn-er-add-relation-shops'));
    expect(screen.getByTestId('btn-er-confirm-add-rel')).toBeInTheDocument();
    expect(screen.queryByTestId('btn-er-confirm-edit-rel')).toBeNull();
  });
});

describe('ER Model: zoom', () => {
  it('starts at 80%', async () => {
    await open([]);
    expect(screen.getByTestId('btn-er-zoom-reset')).toHaveTextContent('80%');
  });
});
