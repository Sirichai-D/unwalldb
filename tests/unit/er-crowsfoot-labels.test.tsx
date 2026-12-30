/** ER Model: a 1:N line's head is a crow's foot, 1:1's an arrowhead, both start in a dot; the line labels can be hidden */
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';
import type { ERDiagramEdge, ERDiagramNode } from '../../src/shared/types/phase6';

const node = (tableName: string, x: number): ERDiagramNode => ({
  tableName,
  x,
  y: 20,
  width: 210,
  height: 80,
  columns: ['id', 'ref'].map((name) => ({ name, type: 'INTEGER', isPrimaryKey: name === 'id', isForeignKey: false, nullable: false })),
});
const edge = (id: string, relationType: '1:1' | '1:N'): ERDiagramEdge => ({
  id,
  constraintName: `fk_${id}`,
  sourceTable: 'a',
  sourceColumn: id === '1' ? 'id' : 'ref',
  targetTable: 'b',
  targetColumn: 'id',
  relationType,
});
const table = (name: string) => [...document.querySelectorAll<HTMLElement>('.p6-er-node')].find((n) => n.textContent?.startsWith(name));

async function open(edges: ERDiagramEdge[]) {
  window.confirm = () => true;
  render(<SyncAndModelingModal isOpen sessionId="sess-1" database="main" dialect="postgres" initialTab="er" mode="model" onClose={() => {}} />);
  await waitFor(() => expect(table('start')).toBeTruthy());
  await act(async () => {
    fireEvent.change(screen.getByTestId('input-er-load-model-file'), {
      target: { files: [{ name: 'm.craftmodel', text: async () => JSON.stringify({ nodes: [node('a', 20), node('b', 400)], edges, zones: [] }) }] },
    });
  });
  expect(table('b')).toBeTruthy();
}

function exportSvg(): Document {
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
  fireEvent.click(screen.getByTestId('btn-er-export-svg'));
  (window as any).Blob = RealBlob;
  return new DOMParser().parseFromString(text, 'image/svg+xml');
}

/** per line: [marker at its start, its head, whether a dot is drawn at its start] */
const ends = (root: ParentNode) =>
  [...root.querySelectorAll('path[marker-end]')].map((p) => [
    p.getAttribute('marker-start'),
    p.getAttribute('marker-end'),
    !!p.parentElement!.querySelector('circle'),
  ]);
const labelTexts = (root: ParentNode) => [...root.querySelectorAll('text')].map((t) => t.textContent).filter((t) => t?.includes('→') || t?.includes('->'));

beforeEach(() => {
  localStorage.clear();
  const api = (window as any).unwalldbApi;
  (window as any).unwalldbApi = {
    ...api,
    table: { ...api.table, listObjects: async () => [{ name: 'start', kind: 'table' }] },
    phase6: {
      ...api.phase6,
      buildERDiagram: async () => ({ success: true, database: 'main', dialect: 'postgres', nodes: [node('start', 0)], edges: [], ddlScript: '', executionTimeMs: 1 }),
    },
  };
});
afterEach(() => vi.restoreAllMocks());

describe('ER Model: line ends', () => {
  it("1:N's head is a crow's foot in place of the arrowhead; both keep the dot", async () => {
    await open([edge('1', '1:1'), edge('2', '1:N')]);
    const svg = document.querySelector('.p6-er-svg')!;
    const expected = [[null, 'url(#er-arrow)', true], [null, 'url(#er-crowsfoot)', true]];
    expect(ends(svg)).toEqual(expected);
    // its tip on the table's edge, as the arrowhead's, so the line runs into the middle prong
    const foot = svg.querySelector('marker#er-crowsfoot')!;
    const arrow = svg.querySelector('marker#er-arrow')!;
    expect(foot.getAttribute('refY')).toBe(String(Number(foot.getAttribute('markerHeight')) / 2));
    expect(foot.getAttribute('refX')).toBe(foot.getAttribute('markerWidth'));
    expect(Number(foot.getAttribute('markerWidth'))).toBeCloseTo(Number(arrow.getAttribute('markerWidth')) * 1.8, 0);
    expect(svg.querySelector('marker#er-crowsfoot')).toBeTruthy();

    const image = exportSvg();
    expect(ends(image)).toEqual(expected);
    expect(image.querySelector('marker#er-crowsfoot')).toBeTruthy();
  });
});

describe('ER Model: line labels', () => {
  it('are shown until turned off, also in the exported image, and the choice is remembered', async () => {
    await open([edge('2', '1:N')]);
    const toggle = () => screen.getByTestId('btn-er-toggle-labels');
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(labelTexts(document.querySelector('.p6-er-svg')!)).toHaveLength(1);

    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(labelTexts(document.querySelector('.p6-er-svg')!)).toHaveLength(0);
    expect(labelTexts(exportSvg())).toHaveLength(0);

    cleanup();
    await open([edge('2', '1:N')]);
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(labelTexts(document.querySelector('.p6-er-svg')!)).toHaveLength(0);
  });
});
