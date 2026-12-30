/** ER Model: what placing looks like and what ends it; several lines between two tables; line labels */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';
import type { ERDiagramEdge, ERDiagramNode } from '../../src/shared/types/phase6';

// these tests work out positions at 100%; the diagram opening at 80% is checked in er-rel-panel.test.tsx
vi.mock('../../src/renderer/components/phase6/er-layout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/components/phase6/er-layout')>()),
  ER_ZOOM_START: 1,
}));

const node = (tableName: string, x: number, y: number, cols = ['id', 'x']): ERDiagramNode => ({
  tableName,
  x,
  y,
  width: 210,
  height: 80,
  columns: cols.map((name) => ({ name, type: 'INTEGER', isPrimaryKey: name === 'id', isForeignKey: false, nullable: false })),
});
const edge = (sourceTable: string, targetTable: string, id = '1', sourceColumn = 'id', targetColumn = 'id'): ERDiagramEdge => ({
  id,
  constraintName: `fk_${id}`,
  sourceTable,
  sourceColumn,
  targetTable,
  targetColumn,
  relationType: '1:N',
});

const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const canvas = () => screen.getByTestId('er-diagram-canvas');
const table = (name: string) => [...document.querySelectorAll<HTMLElement>('.p6-er-node')].find((n) => n.textContent?.startsWith(name));
const box = (name: string) => {
  const el = table(name);
  return el ? [parseFloat(el.style.left), parseFloat(el.style.top)] : null;
};
const size = () => ['width', 'height'].map((a) => Number(document.querySelector('.p6-er-svg')!.getAttribute(a)));
const move = (x: number, y: number) => fireEvent.mouseMove(canvas(), { clientX: x, clientY: y });
const hint = () => screen.queryByText('Click to place · Esc to drop');

/** Opens a model file: its tables stay where the file has them */
async function open(nodes = [node('t0', 20, 20), node('t1', 400, 20)], edges: ERDiagramEdge[] = []) {
  window.confirm = () => true;
  render(<SyncAndModelingModal isOpen sessionId="sess-1" database="main" dialect="postgres" initialTab="er" mode="model" onClose={() => {}} />);
  await waitFor(() => expect(table('start')).toBeTruthy());
  await act(async () => {
    fireEvent.change(screen.getByTestId('input-er-load-model-file'), {
      target: { files: [{ name: 'm.craftmodel', text: async () => JSON.stringify({ nodes, edges, zones: [] }) }] },
    });
  });
  expect(table(nodes[0].tableName)).toBeTruthy();
}
function place(name = 'extra') {
  click('btn-er-create-table');
  fireEvent.change(screen.getByTestId('input-er-new-table-name'), { target: { value: name } });
  click('btn-er-confirm-add-table');
}

beforeEach(() => {
  const api = (window as any).unwalldbApi;
  (window as any).unwalldbApi = {
    ...api,
    table: { ...api.table, listObjects: async () => [{ name: 'start', kind: 'table' }] },
    phase6: {
      ...api.phase6,
      buildERDiagram: async () => ({ success: true, database: 'main', dialect: 'postgres', nodes: [node('start', 0, 0)], edges: [], ddlScript: '', executionTimeMs: 1 }),
    },
  };
});
afterEach(() => vi.restoreAllMocks());

describe('ER Model: placing a table', () => {
  it('marks the table and says what to do, until it is placed', async () => {
    await open();
    expect(hint()).toBeNull();
    place();
    expect(table('extra')).toHaveClass('is-placing');
    expect(table('t0')).not.toHaveClass('is-placing');
    expect(hint()).toBeInTheDocument();
    fireEvent.mouseDown(canvas(), { clientX: 300, clientY: 300, button: 0 });
    expect(table('extra')).not.toHaveClass('is-placing');
    expect(hint()).toBeNull();
  });

  it.each([
    'btn-new-er-diagram', 'btn-er-add-table', 'btn-er-create-table', 'btn-er-add-relation', 'btn-er-open-menu', 'btn-er-export-menu',
    'btn-er-tool-select', 'btn-er-tool-hand', 'btn-er-zone-menu',
  ])('%s ends it, with the table where the mouse left it', async (button) => {
    await open();
    place();
    move(316, 312);
    click(button);
    expect(hint()).toBeNull();
    move(600, 600);
    expect(box('extra')).toEqual([300, 300]);
  });

  it.each(['btn-er-zoom-in', 'btn-er-zoom-out', 'btn-er-zoom-reset', 'btn-er-fit'])('%s only changes the view: placing goes on', async (button) => {
    await open();
    place();
    click(button);
    expect(hint()).toBeInTheDocument();
    const before = box('extra');
    move(500, 500);
    expect(box('extra')).not.toEqual(before);
  });

  it('Auto Layout works on the diagram as it was dropped', async () => {
    // dropping moves b off the line from a to c
    await open([node('a', 20, 20), node('b', 270, 20), node('c', 520, 20)], [edge('a', 'c')]);
    place();
    move(316, 412);
    click('btn-auto-layout-er');
    expect(hint()).toBeNull();
    click('btn-er-undo');
    expect(box('extra')).toEqual([300, 400]);
    expect(box('b')).not.toEqual([270, 20]);
  });

  it('Undo takes the added table away in one step', async () => {
    await open();
    place();
    move(316, 312);
    click('btn-er-undo');
    expect(hint()).toBeNull();
    expect(table('extra')).toBeUndefined();
    expect(table('t0')).toBeTruthy();
  });

  it('keeps the canvas size while the mouse moves, and fits it on the drop', async () => {
    await open();
    place();
    const before = size();
    move(1500, 1200);
    expect(size()).toEqual(before);
    move(60, 60);
    expect(size()).toEqual(before);
    fireEvent.mouseDown(canvas(), { clientX: 1516, clientY: 1212, button: 0 });
    expect(size()).toEqual([1500 + 210 + 40, 1200 + 28 + 24 + 2 + 40]);
  });

  it('listens for keys once, not anew for every mouse move; Escape drops it where it is now', async () => {
    await open();
    place();
    const added = vi.spyOn(window, 'addEventListener');
    move(100, 100);
    move(200, 200);
    move(316, 312);
    expect(added.mock.calls.filter(([type, , capture]) => type === 'keydown' && capture === true)).toEqual([]);
    fireEvent.keyDown(window, { key: 'Escape' });
    move(600, 600);
    expect(box('extra')).toEqual([300, 300]);
  });
});

describe('ER Model: keys of a selected zone', () => {
  it('are bound once while it is renamed, and Delete removes it from the diagram as it is now', async () => {
    await open();
    click('btn-er-zone-menu');
    click('btn-er-zone-shape-rect');
    fireEvent.mouseDown(canvas(), { clientX: 0, clientY: 200, button: 0 });
    fireEvent.mouseMove(window, { clientX: 300, clientY: 400 });
    fireEvent.mouseUp(window, { clientX: 300, clientY: 400 });
    fireEvent.click(canvas());
    const added = vi.spyOn(window, 'addEventListener');
    const label = screen.getByTestId('input-er-zone-label');
    fireEvent.change(label, { target: { value: 'S' } });
    fireEvent.change(label, { target: { value: 'Sales' } });
    expect(added.mock.calls.filter(([type, , capture]) => type === 'keydown' && capture === true)).toEqual([]);
    fireEvent.click(screen.getByTitle('Remove t1'));
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(document.querySelector('.p6-er-zone')).toBeNull();
    expect(table('t1')).toBeUndefined();
    expect(table('t0')).toBeTruthy();
  });
});

describe('ER Model: lines between the same two tables', () => {
  const paths = () => [...document.querySelectorAll('.p6-er-svg > g path:not(.p6-er-edge-hit)')].map((p) => p.getAttribute('d')!);
  const labels = () => [...document.querySelectorAll('.p6-er-svg text')].map((t) => Number(t.getAttribute('y')));
  const minGap = (ys: number[]) => {
    const sorted = [...ys].sort((a, b) => a - b);
    return Math.min(...sorted.slice(1).map((y, i) => y - sorted[i]));
  };
  const sideBySide = [node('a', 20, 20), node('b', 400, 20)];
  const stacked = [node('a', 20, 20), node('b', 20, 300)];

  it.each([
    ['side by side', sideBySide],
    ['one above the other', stacked],
  ])('are drawn apart, labels too, whichever way they point: %s', async (_name, nodes) => {
    await open(nodes, [edge('a', 'b', '1'), edge('a', 'b', '2'), edge('b', 'a', '3'), edge('a', 'b', '4', 'x', 'x')]);
    expect(new Set(paths()).size).toBe(4);
    expect(minGap(labels())).toBeGreaterThanOrEqual(17.9);
    // the curves themselves, not only their direction
    const curves = paths().map((d) => d.match(/C (.*) L/)![1].split(/[ ,]+/).slice(0, 4).join());
    expect(new Set(curves).size).toBe(4);
  });

  it('a single line is drawn as before', async () => {
    await open(sideBySide, [edge('a', 'b')]);
    expect(paths()).toEqual(['M 230 60 C 315 60, 315 60, 386 60 L 400 60']);
    expect(labels()).toEqual([54]);
  });

  it('labels have a background and lie over every line, also in the exported image', async () => {
    await open(sideBySide, [edge('a', 'b', '1'), edge('a', 'b', '2')]);
    const order = (root: ParentNode) => [...root.querySelectorAll('path:not(.p6-er-edge-hit), rect, text')].map((e) => e.tagName);
    const svg = document.querySelector('.p6-er-svg')!;
    svg.querySelector('defs')!.remove();
    expect(order(svg)).toEqual(['path', 'path', 'rect', 'text', 'rect', 'text']);

    let text = '';
    const RealBlob = window.Blob;
    (window as any).Blob = class extends RealBlob {
      constructor(parts: BlobPart[], opts?: BlobPropertyBag) {
        super(parts, opts);
        text = parts.join('');
      }
    };
    URL.createObjectURL = (() => 'blob:x') as any;
    URL.revokeObjectURL = (() => {}) as any;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    click('btn-er-export-menu');
    click('btn-er-export-svg');
    (window as any).Blob = RealBlob;
    const image = new DOMParser().parseFromString(text, 'image/svg+xml');
    expect(image.querySelector('parsererror')).toBeNull();
    image.querySelector('defs')!.remove();
    expect(order(image).slice(0, 6)).toEqual(['path', 'path', 'rect', 'text', 'rect', 'text']);
  });
});
