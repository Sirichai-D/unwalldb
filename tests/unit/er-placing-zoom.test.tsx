/** ER Model: zoom shortcuts, new tables placed with the mouse, and tables moved off relationship lines */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';
import { moveErNodesOffEdges, erNodeHeight, computeErEdgeGeometry, erVisibleColumns, erAnchoredScroll, erFitView } from '../../src/renderer/components/phase6/er-layout';
import type { ERDiagramEdge, ERDiagramNode } from '../../src/shared/types/phase6';

// these tests work out positions at 100%; the diagram opening at 80% is checked in er-rel-panel.test.tsx
vi.mock('../../src/renderer/components/phase6/er-layout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/components/phase6/er-layout')>()),
  ER_ZOOM_START: 1,
}));

const node = (tableName: string, x: number, y: number, cols = ['id']): ERDiagramNode => ({
  tableName,
  x,
  y,
  width: 210,
  height: 80,
  columns: cols.map((name) => ({ name, type: 'INTEGER', isPrimaryKey: name === 'id', isForeignKey: false, nullable: false })),
});
const edge = (sourceTable: string, targetTable: string): ERDiagramEdge => ({
  id: `${sourceTable}-${targetTable}`,
  constraintName: `fk_${sourceTable}`,
  sourceTable,
  sourceColumn: 'id',
  targetTable,
  targetColumn: 'id',
  relationType: '1:N',
});

const cols = (n: number) => ['id', ...Array.from({ length: n - 1 }, (_, i) => `c${i + 1}`)];
const link = (table: string, column: string, other = 'other'): ERDiagramEdge => ({
  ...edge(table, other),
  id: `${table}.${column}`,
  sourceColumn: column,
});
const shownNames = (n: ERDiagramNode, edges: ERDiagramEdge[]) => erVisibleColumns(n, edges).columns.map((c) => c.name);

describe('columns a table shows', () => {
  it('shows the first 9 and hides the rest behind a "more" row', () => {
    const t = node('t', 0, 0, cols(15));
    const v = erVisibleColumns(t, []);
    expect(v.columns.map((c) => c.name)).toEqual(cols(9));
    expect(v.hiddenCount).toBe(6);
    // header + 9 rows + the "more" row + border
    expect(erNodeHeight(t, [])).toBe(28 + 10 * 24 + 2);
  });

  it('brings up a linked column that would be hidden, and drops an unlinked one for it', () => {
    const t = node('t', 0, 0, cols(15));
    expect(shownNames(t, [link('t', 'c13')])).toEqual([...cols(8), 'c13']);
    // a line meets the row of a column brought up: the 9th row
    expect(computeErEdgeGeometry(t, node('other', 400, 0), 'c13', 'id', [link('t', 'c13')]).y1).toBe(28 + 8 * 24 + 12);
  });

  it('with more than 9 linked columns shows them all and none of the others', () => {
    const t = node('t', 0, 0, cols(15));
    const linked = ['c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c10', 'c11', 'c12', 'c14'];
    expect(shownNames(t, linked.map((c) => link('t', c)))).toEqual(linked);
  });

  it('shows every column when expanded, and has no "more" row with 9 or fewer', () => {
    expect(erVisibleColumns({ ...node('t', 0, 0, cols(15)), expanded: true }, []).columns).toHaveLength(15);
    const small = erVisibleColumns(node('t', 0, 0, cols(9)), []);
    expect([small.columns.length, small.canCollapse]).toEqual([9, false]);
  });
});

describe('relationship line end', () => {
  it('ends in a straight piece as long as the arrowhead, from either side', () => {
    // close tables, the target column well below: the curve bends right up to its end
    const src = node('s', 20, 20, ['id', 'a', 'b', 'c', 'ref']);
    const dst = node('d', 270, 20);
    expect(computeErEdgeGeometry(src, dst, 'ref', 'id', []).pathD).toMatch(/, 256 60 L 270 60$/);
    expect(computeErEdgeGeometry(dst, src, 'id', 'ref', []).pathD).toMatch(/, 244 156 L 230 156$/);
  });
});

describe('moveErNodesOffEdges', () => {
  it('moves a table off a line running across it; the line ends stay and nothing overlaps', () => {
    // a — b — c in one row: the line a→c runs straight through b
    const nodes = [node('a', 20, 20), node('b', 270, 20), node('c', 520, 20)];
    const out = moveErNodesOffEdges(nodes, [edge('a', 'c')]);
    const [a, b, c] = out;
    expect([a.x, a.y, c.x, c.y]).toEqual([20, 20, 520, 20]);
    expect(b.x).toBe(270);
    // b is now clear of the line (y1 = y2 = 20 + 28 + 12 = 60)
    expect(b.y > 60 + 3 || b.y + erNodeHeight(b, []) < 60 - 3).toBe(true);
    expect(b.y).toBeGreaterThanOrEqual(8);
  });

  it('leaves pinned tables and a diagram without crossings alone', () => {
    const nodes = [node('a', 20, 20), node('b', 270, 20), node('c', 520, 20)];
    expect(moveErNodesOffEdges(nodes, [edge('a', 'c')], new Set(['b']))).toEqual(nodes);
    expect(moveErNodesOffEdges(nodes, [edge('a', 'b')])).toEqual(nodes);
  });
});

let loaded = [node('t0', 0, 0), node('t1', 0, 0)];
beforeEach(() => {
  const api = (window as any).unwalldbApi;
  (window as any).unwalldbApi = {
    ...api,
    table: { ...api.table, listObjects: async () => loaded.map((n) => ({ name: n.tableName, kind: 'table' })) },
    phase6: {
      ...api.phase6,
      buildERDiagram: async () => ({ success: true, database: 'main', dialect: 'postgres', nodes: loaded, edges: [], ddlScript: '', executionTimeMs: 1 }),
    },
  };
});

const box = (name: string) => {
  const el = [...document.querySelectorAll<HTMLElement>('.p6-er-node')].find((n) => n.textContent?.startsWith(name))!;
  return el ? [parseFloat(el.style.left), parseFloat(el.style.top)] : null;
};
async function open() {
  render(<SyncAndModelingModal isOpen sessionId="sess-1" database="main" dialect="postgres" initialTab="er" mode="model" onClose={() => {}} />);
  await waitFor(() => expect(box('t1')).not.toBeNull());
}
const zoomLabel = () => screen.getByTestId('btn-er-zoom-reset');

describe('ER Model zoom shortcuts', () => {
  it('Ctrl + = / - / 0 zoom by key position, whatever the layout types (Thai here)', async () => {
    await open();
    fireEvent.keyDown(window, { key: 'ช', code: 'Equal', ctrlKey: true });
    fireEvent.keyDown(window, { key: '+', code: 'NumpadAdd', ctrlKey: true });
    expect(zoomLabel()).toHaveTextContent('120%');
    fireEvent.keyDown(window, { key: 'ข', code: 'Minus', ctrlKey: true });
    expect(zoomLabel()).toHaveTextContent('110%');
    fireEvent.keyDown(window, { key: 'จ', code: 'Digit0', ctrlKey: true });
    expect(zoomLabel()).toHaveTextContent('100%');
  });

  it('Ctrl + wheel zooms the diagram', async () => {
    await open();
    fireEvent.wheel(screen.getByTestId('er-diagram-canvas'), { deltaY: -100, ctrlKey: true });
    expect(zoomLabel()).toHaveTextContent('110%');
  });
});

describe('ER zoom arithmetic', () => {
  it('keeps the diagram point under the anchor where it is', () => {
    const scroll = erAnchoredScroll({ x: 400, y: 250 }, { x: 100, y: 50 }, 2);
    expect(scroll).toEqual({ left: 700, top: 450 });
    expect([(scroll.left + 100) / 2, (scroll.top + 50) / 2]).toEqual([400, 250]);
  });

  it('fits tables and zones, rounding down, never above 100% nor below 25%', () => {
    const zone = { id: 'z', label: 'Z', shape: 'rect', color: '#3b82f6', x: 1000, y: 500, width: 460, height: 300 } as any;
    // 100..1460 by 100..800 and 20 around: 1400 x 740
    expect(erFitView([node('a', 100, 100)], [], [zone], 600, 400)).toEqual({ zoom: 0.42, x: 80, y: 80 });
    expect(erFitView([node('a', 100, 100)], [], [], 2000, 2000)?.zoom).toBe(1);
    expect(erFitView([node('a', 0, 0), node('b', 9000, 0)], [], [], 600, 400)?.zoom).toBe(0.25);
    expect(erFitView([], [], [], 600, 400)).toBeNull();
  });
});

describe('ER Model zoom keeps its place', () => {
  const canvas = () => {
    const el = screen.getByTestId('er-diagram-canvas');
    // jsdom has no layout: the canvas is at 0,0 and shows 600 x 400
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 600 });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: 400 });
    return el;
  };
  const scrollTo = (left: number, top: number) => Object.assign(canvas(), { scrollLeft: left, scrollTop: top });
  const scroll = () => [canvas().scrollLeft, canvas().scrollTop].map(Math.round);
  const wheel = (deltaY: number) => fireEvent.wheel(canvas(), { deltaY, ctrlKey: true, clientX: 200, clientY: 100 });

  it('goes from 25% to 200%, and steps back onto the 10% grid', async () => {
    loaded = [node('t0', 0, 0), node('t1', 0, 0)];
    await open();
    for (let i = 0; i < 15; i++) wheel(-100);
    expect(zoomLabel()).toHaveTextContent('200%');
    for (let i = 0; i < 25; i++) wheel(100);
    expect(zoomLabel()).toHaveTextContent('25%');
    wheel(-100);
    expect(zoomLabel()).toHaveTextContent('30%');
  });

  it('Ctrl + wheel zooms around the mouse, time after time', async () => {
    await open();
    scrollTo(300, 400); // under the mouse: 500, 500
    wheel(-100);
    expect(scroll()).toEqual([350, 450]); // 500 * 1.1 - 200, 500 * 1.1 - 100
    wheel(-100);
    expect(scroll()).toEqual([400, 500]);
    // two before the screen is drawn again
    act(() => {
      wheel(-100);
      wheel(-100);
    });
    expect(zoomLabel()).toHaveTextContent('140%');
    expect(scroll()).toEqual([500, 600]);
  });

  it('a step past the limit does not move the diagram later', async () => {
    await open();
    for (let i = 0; i < 10; i++) wheel(-100);
    expect(zoomLabel()).toHaveTextContent('200%');
    scrollTo(1000, 1000);
    wheel(-100);
    expect(scroll()).toEqual([1000, 1000]);
  });

  it('the buttons and keys zoom around the middle of what is shown', async () => {
    await open();
    scrollTo(200, 300); // in the middle: 500, 500
    fireEvent.click(screen.getByTestId('btn-er-zoom-in'));
    expect(scroll()).toEqual([250, 350]);
    fireEvent.keyDown(window, { key: '=', code: 'Equal', ctrlKey: true });
    expect(scroll()).toEqual([300, 400]);
    fireEvent.click(screen.getByTestId('btn-er-zoom-reset'));
    expect(scroll()).toEqual([200, 300]);
    fireEvent.click(screen.getByTestId('btn-er-zoom-out'));
    fireEvent.keyDown(window, { key: '0', code: 'Digit0', ctrlKey: true });
    expect(scroll()).toEqual([200, 300]);
  });

  it('Fit shows the whole diagram, also when the zoom stays the same', async () => {
    window.confirm = () => true; // loading a model replaces this one
    await open();
    canvas();
    const wide = [node('a', 0, 0), node('b', 0, 0)];
    fireEvent.click(screen.getByTestId('btn-er-fit'));
    // two tables fit at 100%, scrolled to the top left
    expect(zoomLabel()).toHaveTextContent('100%');
    scrollTo(900, 700);
    fireEvent.click(screen.getByTestId('btn-er-fit'));
    expect(scroll()).toEqual([0, 0]);

    await act(async () => {
      fireEvent.change(screen.getByTestId('input-er-load-model-file'), {
        target: { files: [{ name: 'm.craftmodel', text: async () => JSON.stringify({ nodes: [{ ...wide[0], x: 500, y: 520 }, { ...wide[1], x: 1450, y: 520 }], edges: [], zones: [] }) }] },
      });
    });
    fireEvent.click(screen.getByTestId('btn-er-fit'));
    // 500..1660 and 20 around is 1200 wide: 600 / 1200
    expect(zoomLabel()).toHaveTextContent('50%');
    expect(scroll()).toEqual([240, 250]);
  });

  it('Fit has nothing to do on an empty diagram', async () => {
    window.confirm = () => true;
    await open();
    expect(screen.getByTestId('btn-er-fit')).toBeEnabled();
    fireEvent.click(screen.getByTitle('Remove t0'));
    fireEvent.click(screen.getByTitle('Remove t1'));
    expect(screen.getByTestId('btn-er-fit')).toBeDisabled();
  });
});

describe('ER Model: a new table follows the mouse until a click drops it', () => {
  it('drops it where the mouse is, at any zoom, and one undo removes it', async () => {
    await open();
    fireEvent.click(screen.getByTestId('btn-er-zoom-in'));
    fireEvent.click(screen.getByTestId('btn-er-zoom-in')); // 120%
    fireEvent.click(screen.getByTestId('btn-er-create-table'));
    fireEvent.change(screen.getByTestId('input-er-new-table-name'), { target: { value: 'extra' } });
    fireEvent.click(screen.getByTestId('btn-er-confirm-add-table'));

    const canvas = screen.getByTestId('er-diagram-canvas');
    fireEvent.mouseMove(canvas, { clientX: 600, clientY: 480 });
    // jsdom puts the diagram at 0,0: 600 / 1.2 - 16, 480 / 1.2 - 12
    expect(box('extra')).toEqual([484, 388]);
    fireEvent.mouseDown(canvas, { clientX: 720, clientY: 600 });
    fireEvent.click(canvas, { clientX: 720, clientY: 600 });
    expect(box('extra')).toEqual([584, 488]);
    // placed: moving the mouse no longer moves it
    fireEvent.mouseMove(canvas, { clientX: 100, clientY: 100 });
    expect(box('extra')).toEqual([584, 488]);

    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(box('extra')).toBeNull();
    expect(box('t1')).not.toBeNull();
  });
});

describe('ER Model: a table with many columns', () => {
  it('shows 9 with "… N more columns", and every column after a click', async () => {
    loaded = [node('t0', 0, 0), node('t1', 0, 0, cols(12))];
    await open();
    const rows = () => [...document.querySelectorAll('.p6-er-node')][1].querySelectorAll('.p6-er-node-col').length;
    expect(rows()).toBe(9);
    const more = screen.getByTestId('btn-er-columns-t1');
    expect(more).toHaveTextContent('… 3 more columns');
    fireEvent.click(more);
    expect(rows()).toBe(12);
    expect(more).toHaveTextContent('Show fewer columns');
    fireEvent.click(more);
    expect(rows()).toBe(9);
    expect(screen.queryByTestId('btn-er-columns-t0')).toBeNull();
  });
});

describe('ER Model: the hand scrolls the diagram', () => {
  const canvas = () => screen.getByTestId('er-diagram-canvas');
  const firstTable = () => document.querySelector<HTMLElement>('.p6-er-node')!;

  it('Ctrl + drag on a table scrolls the diagram and leaves the table where it is', async () => {
    loaded = [node('t0', 0, 0), node('t1', 0, 0)];
    await open();
    const before = box('t0');
    fireEvent.mouseDown(firstTable(), { clientX: 300, clientY: 300, ctrlKey: true, button: 0 });
    fireEvent.mouseMove(window, { clientX: 200, clientY: 250 });
    fireEvent.mouseUp(window);
    expect([canvas().scrollLeft, canvas().scrollTop]).toEqual([100, 50]);
    fireEvent.mouseMove(canvas(), { clientX: 0, clientY: 0 });
    expect(box('t0')).toEqual(before);
  });

  it('Ctrl + click on a table\'s Remove button does not remove it', async () => {
    await open();
    const remove = screen.getByTitle('Remove t0');
    fireEvent.mouseDown(remove, { ctrlKey: true, button: 0 });
    fireEvent.mouseUp(window);
    fireEvent.click(remove, { ctrlKey: true });
    expect(box('t0')).not.toBeNull();
  });

  it('with the Hand tool a plain drag scrolls; Select goes back to moving tables', async () => {
    await open();
    fireEvent.click(screen.getByTestId('btn-er-tool-hand'));
    fireEvent.mouseDown(canvas(), { clientX: 500, clientY: 400, button: 0 });
    fireEvent.mouseMove(window, { clientX: 470, clientY: 380 });
    fireEvent.mouseUp(window);
    expect([canvas().scrollLeft, canvas().scrollTop]).toEqual([30, 20]);

    fireEvent.click(screen.getByTestId('btn-er-tool-select'));
    const before = box('t0')!;
    fireEvent.mouseDown(firstTable(), { clientX: 0, clientY: 0, button: 0 });
    fireEvent.mouseMove(canvas(), { clientX: 40, clientY: 30 });
    fireEvent.mouseUp(canvas());
    expect(box('t0')).toEqual([before[0] + 40, before[1] + 30]);
  });
});

describe('ER Model: zones', () => {
  const canvas = () => screen.getByTestId('er-diagram-canvas');
  const zones = () => [...document.querySelectorAll<HTMLElement>('.p6-er-zone:not(.is-draft)')];
  const rect = (el: HTMLElement) => [el.style.left, el.style.top, el.style.width, el.style.height].map(parseFloat);
  const drag = (target: Element, from: [number, number], to: [number, number]) => {
    fireEvent.mouseDown(target, { clientX: from[0], clientY: from[1], button: 0 });
    fireEvent.mouseMove(window, { clientX: to[0], clientY: to[1] });
    fireEvent.mouseUp(window, { clientX: to[0], clientY: to[1] });
  };
  const drawZone = (color: string, shape: string, from: [number, number], to: [number, number]) => {
    fireEvent.click(screen.getByTestId('btn-er-zone-menu'));
    fireEvent.click(screen.getByTestId(`btn-er-zone-color-${color}`));
    fireEvent.click(screen.getByTestId(`btn-er-zone-shape-${shape}`));
    drag(canvas(), from, to);
  };

  it('draws one with the chosen shape and colour where the mouse dragged, at any zoom; one undo removes it', async () => {
    loaded = [node('t0', 0, 0), node('t1', 0, 0)];
    await open();
    fireEvent.click(screen.getByTestId('btn-er-zoom-out')); // 90%
    // dragged up and left: the corners still make the rectangle
    drawZone('22c55e', 'ellipse', [540, 450], [90, 180]);
    expect(zones()).toHaveLength(1);
    expect(rect(zones()[0])).toEqual([100, 200, 500, 300]);
    expect(zones()[0].className).toContain('p6-er-zone-ellipse');
    expect(zones()[0].style.borderColor).toBe('rgb(34, 197, 94)');
    expect(screen.getByTestId('input-er-zone-label')).toHaveValue('Zone 1');
    // back to Select: the next drag draws nothing
    drag(canvas(), [10, 10], [300, 300]);
    expect(zones()).toHaveLength(1);
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(zones()).toHaveLength(0);
  });

  it('a tiny drag or Escape draws nothing', async () => {
    await open();
    drawZone('3b82f6', 'rect', [100, 100], [110, 105]);
    expect(zones()).toHaveLength(0);
    fireEvent.click(screen.getByTestId('btn-er-zone-menu'));
    fireEvent.click(screen.getByTestId('btn-er-zone-shape-rect'));
    fireEvent.keyDown(window, { key: 'Escape' });
    drag(canvas(), [100, 100], [400, 400]);
    expect(zones()).toHaveLength(0);
  });

  it('moving a zone carries the tables inside it, not the others; renaming is one undo step', async () => {
    await open();
    const [t0, t1] = [box('t0')!, box('t1')!];
    // around t0 only (t0 at 20,20; 210 x 54)
    drawZone('3b82f6', 'rounded', [0, 0], [250, 100]);
    drag(zones()[0], [50, 90], [150, 290]);
    expect(rect(zones()[0]).slice(0, 2)).toEqual([100, 200]);
    expect(box('t0')).toEqual([t0[0] + 100, t0[1] + 200]);
    expect(box('t1')).toEqual(t1);

    const label = screen.getByTestId('input-er-zone-label');
    fireEvent.focus(label);
    fireEvent.change(label, { target: { value: 'S' } });
    fireEvent.change(label, { target: { value: 'Sales' } });
    expect(zones()[0]).toHaveTextContent('Sales');
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(zones()[0]).toHaveTextContent('Zone 1');
  });

  it('is saved in the model file and opened again; a file without zones still opens', async () => {
    await open();
    drawZone('a855f7', 'rect', [0, 0], [300, 200]);
    // the saved file's text, as handed to the Blob it is downloaded from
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
    fireEvent.click(screen.getByTestId('btn-er-export-menu'));
    fireEvent.click(screen.getByTestId('btn-er-save-model'));
    (window as any).Blob = RealBlob;
    expect(JSON.parse(text).zones).toHaveLength(1);

    const openFile = async (content: string) =>
      act(async () => {
        fireEvent.change(screen.getByTestId('input-er-load-model-file'), { target: { files: [{ name: 'm.craftmodel', text: async () => content }] } });
      });
    window.confirm = () => true;
    await openFile(JSON.stringify({ ...JSON.parse(text), zones: [] }));
    expect(zones()).toHaveLength(0);
    await openFile(text);
    expect(zones()).toHaveLength(1);
    expect(zones()[0].style.borderColor).toBe('rgb(168, 85, 247)');
    const { zones: _omit, ...old } = JSON.parse(text);
    await openFile(JSON.stringify(old));
    expect(zones()).toHaveLength(0);
    expect(box('t0')).not.toBeNull();
  });
});
