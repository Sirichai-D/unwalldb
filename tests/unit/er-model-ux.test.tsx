import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';

// The sizes the node renders with: 28px header, 24px per column, 1px border
const realHeight = (cols: number) => 28 + cols * 24 + 2;

const TYPES: [string, string][] = [
  ['CHARACTER VARYING(120)', 'varchar(120)'],
  ['CHARACTER VARYING', 'varchar'],
  ['CHARACTER(2)', 'char(2)'],
  ['TIMESTAMP WITHOUT TIME ZONE', 'timestamp'],
  ['TIMESTAMP WITH TIME ZONE', 'timestamptz'],
  ['TIME WITHOUT TIME ZONE', 'time'],
  ['DOUBLE PRECISION', 'double'],
  ['INTEGER', 'int'],
  ['NUMERIC(10,2)', 'numeric(10,2)'],
];

const COLUMN_COUNTS = [9, 3, 2, 4, 12];

const makeNodes = (counts: number[]) =>
  counts.map((count, i) => ({
    tableName: `t${i}`,
    x: 0,
    y: 0,
    width: 260,
    height: 88,
    columns: Array.from({ length: count }, (_, c) => ({
      name: `c${c}`,
      type: TYPES[c % TYPES.length][0],
      isPrimaryKey: c === 0,
      isForeignKey: false,
      nullable: true,
    })),
  }));

let listObjects: ReturnType<typeof vi.fn>;
let buildERDiagram: ReturnType<typeof vi.fn>;

function setup(counts: number[] = COLUMN_COUNTS) {
  const nodes = makeNodes(counts);
  listObjects = vi.fn(async () => nodes.map((n) => ({ name: n.tableName, kind: 'table' })));
  buildERDiagram = vi.fn(async () => ({
    success: true,
    database: 'main',
    dialect: 'postgres',
    nodes,
    edges: [],
    ddlScript: '',
    executionTimeMs: 1,
  }));
  const api = (window as any).unwalldbApi;
  (window as any).unwalldbApi = {
    ...api,
    table: { ...api.table, listObjects },
    phase6: { ...api.phase6, buildERDiagram },
  };
}

const modal = (props: Partial<React.ComponentProps<typeof SyncAndModelingModal>> = {}) => (
  <SyncAndModelingModal
    isOpen={true}
    sessionId="sess-1"
    database="main"
    dialect="postgres"
    initialTab="er"
    mode="model"
    onClose={vi.fn()}
    {...props}
  />
);

const boxes = () =>
  [...document.querySelectorAll<HTMLElement>('.p6-er-node')].map((el) => ({
    x: parseFloat(el.style.left),
    y: parseFloat(el.style.top),
    w: parseFloat(el.style.width),
    h: realHeight(el.querySelectorAll('.p6-er-node-col').length),
  }));

function expectNoOverlap(count: number) {
  const all = boxes();
  expect(all).toHaveLength(count);
  all.forEach((a, i) =>
    all.slice(i + 1).forEach((b) => {
      const apart = a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y;
      expect(apart, `${JSON.stringify(a)} overlaps ${JSON.stringify(b)}`).toBe(true);
    })
  );
}

const loaded = () => waitFor(() => expect(boxes().length).toBeGreaterThan(0));

describe('ER model UX', () => {
  beforeEach(() => setup());

  it('loads up to 30 tables on open without a picker', async () => {
    setup(Array(30).fill(2));
    render(modal());
    await loaded();
    expect(boxes()).toHaveLength(30);
    expect(screen.queryByTestId('er-load-tables-dialog')).not.toBeInTheDocument();
  });

  it('opens the table picker on open when there are more than 30 tables', async () => {
    setup(Array(31).fill(2));
    render(modal());
    expect(await screen.findByTestId('er-load-tables-dialog')).toBeInTheDocument();
    expect(buildERDiagram).not.toHaveBeenCalled();
  });

  it('does not load without a session', async () => {
    render(modal({ sessionId: '' }));
    await act(async () => {});
    expect(listObjects).not.toHaveBeenCalled();
    expect(buildERDiagram).not.toHaveBeenCalled();
  });

  it('loads once per open and keeps the diagram when switching tabs', async () => {
    const { rerender } = render(modal({ mode: 'all', initialTab: 'structure' }));
    await act(async () => {});
    expect(buildERDiagram).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('tab-er-diagram'));
    await loaded();
    fireEvent.click(screen.getByTestId('tab-data-sync'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('tab-er-diagram'));
    });
    rerender(modal({ mode: 'all', initialTab: 'structure' }));
    expect(buildERDiagram).toHaveBeenCalledTimes(1);
  });

  it('does not replace a diagram started while the automatic load is running', async () => {
    let finish!: () => void;
    const tables = [{ name: 't0', kind: 'table' }];
    listObjects.mockImplementation(() => new Promise((done) => (finish = () => done(tables))));
    render(modal());
    await waitFor(() => expect(finish).toBeDefined());
    fireEvent.click(screen.getByTestId('btn-er-create-table'));
    fireEvent.change(screen.getByTestId('input-er-new-table-name'), { target: { value: 'mine' } });
    fireEvent.click(screen.getByTestId('btn-er-confirm-add-table'));
    await act(async () => finish());
    await waitFor(() => expect(buildERDiagram).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getByText('mine')).toBeInTheDocument();
    expect(screen.queryByText('t0')).not.toBeInTheDocument();
    expect(boxes()).toHaveLength(1);
  });

  it('lays out loaded tables by their real height, and again on Auto Layout', async () => {
    render(modal());
    await loaded();
    expectNoOverlap(5);
    fireEvent.click(screen.getByText('Auto Layout'));
    expectNoOverlap(5);
    // second row starts below the tallest table of the first row
    expect(boxes()[3].y).toBeGreaterThanOrEqual(boxes()[0].y + realHeight(9) + 40);
  });

  it('lays out a picker load by real height', async () => {
    setup(Array(31).fill(12));
    render(modal());
    await screen.findByTestId('er-load-tables-dialog');
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-er-confirm-load-tables'));
    });
    expectNoOverlap(31);
  });

  it('places added tables clear of dragged ones without moving them', async () => {
    render(modal());
    await loaded();
    const first = document.querySelector<HTMLElement>('.p6-er-node')!;
    const canvas = screen.getByTestId('er-diagram-canvas');
    // drag t0 down to where the next table would go
    fireEvent.mouseDown(first, { clientX: 0, clientY: 0 });
    fireEvent.mouseMove(canvas, { clientX: 580, clientY: 330 });
    fireEvent.mouseUp(canvas);
    const dragged = boxes()[0];

    fireEvent.click(screen.getByTestId('btn-er-create-table'));
    fireEvent.change(screen.getByTestId('input-er-new-table-name'), { target: { value: 'extra' } });
    fireEvent.click(screen.getByTestId('btn-er-confirm-add-table'));

    expectNoOverlap(6);
    expect(boxes()[0]).toEqual(dragged);
  });

  it('shows short column types and keeps the full type in the title', async () => {
    setup([TYPES.length]);
    render(modal());
    await loaded();
    const cells = [...document.querySelectorAll('.p6-er-node-col > span:last-child')];
    expect(cells.map((c) => c.textContent)).toEqual(TYPES.map(([, short]) => short));
    expect(cells.map((c) => c.getAttribute('title'))).toEqual(TYPES.map(([full]) => full));

    // the stored type is untouched
    fireEvent.click(screen.getByTestId('btn-er-edit-table-t0'));
    expect((screen.getByTestId('input-er-edit-table-cols') as HTMLInputElement).value).toContain(
      'CHARACTER VARYING(120)'
    );
  });

  it('keeps the status line visible by letting the canvas shrink (CSS)', async () => {
    render(modal());
    await loaded();
    // the canvas shares a row with the relationships panel
    const tab = screen.getByTestId('er-diagram-canvas').parentElement!.parentElement!;
    expect(tab).toHaveClass('p6-er-tab');
    expect(screen.getByTestId('p6-sync-status-banner').parentElement).toBe(tab.parentElement);

    // jsdom has no layout, so check the rules themselves
    const css = readFileSync(resolve(__dirname, '../../src/renderer/components/phase6/phase6.css'), 'utf8');
    expect(css).toMatch(/\.p6-floating-body > \.p6-er-tab > \.p6-er-main \{\s*flex: 1 1 0;/);
    expect(css).toMatch(/\.p6-floating-body > \.p6-result-banner \{\s*flex-shrink: 0;/);
  });
});
