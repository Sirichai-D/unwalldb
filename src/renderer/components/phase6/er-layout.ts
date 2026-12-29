import type { ERDiagramEdge, ERDiagramModel, ERDiagramNode, ERDiagramZone } from '../../../shared/types/phase6';

// ER node pixel sizes (.p6-er-node-header / .p6-er-node-col / 1px border in phase6.css)
export const ER_HEADER_H = 28;
export const ER_ROW_H = 24;
export const ER_NODE_W = 210;
export const ER_GAP = 40;
export const ER_AUTO_LOAD_MAX_TABLES = 30;

// A table shows at most this many columns until it is expanded
export const ER_VISIBLE_COLUMNS = 9;

type ErColumn = ERDiagramNode['columns'][number];
const linkedCache = new WeakMap<ERDiagramEdge[], Map<string, Set<string>>>();
// The columns of each table that a relationship line uses
function linkedColumns(edges: ERDiagramEdge[]): Map<string, Set<string>> {
  let map = linkedCache.get(edges);
  if (!map) {
    map = new Map();
    for (const e of edges) {
      for (const [table, col] of [[e.sourceTable, e.sourceColumn], [e.targetTable, e.targetColumn]]) {
        if (!map.has(table)) map.set(table, new Set());
        map.get(table)!.add(col.toLowerCase());
      }
    }
    linkedCache.set(edges, map);
  }
  return map;
}

/**
 * The columns a table shows: its linked columns always, then the others in order up to 9 in all
 * (only the linked ones when there are 9 or more); every column when it is expanded or has no more.
 * `canCollapse`: some columns can be hidden, so the table has a "more" / "fewer" row.
 */
export function erVisibleColumns(node: ERDiagramNode, edges: ERDiagramEdge[]): { columns: ErColumn[]; hiddenCount: number; canCollapse: boolean } {
  const linked = linkedColumns(edges).get(node.tableName);
  const isLinked = (c: ErColumn) => Boolean(linked?.has(c.name.toLowerCase()));
  let room = ER_VISIBLE_COLUMNS - node.columns.filter(isLinked).length;
  const short = node.columns.filter((c) => isLinked(c) || room-- > 0);
  const canCollapse = short.length < node.columns.length;
  if (!canCollapse || node.expanded) return { columns: node.columns, hiddenCount: 0, canCollapse };
  return { columns: short, hiddenCount: node.columns.length - short.length, canCollapse };
}

export const ER_ZOOM_MIN = 0.25;
export const ER_ZOOM_MAX = 2;
/** The zoom a diagram opens at, and the one Reset (Ctrl + 0) goes back to */
export const ER_ZOOM_START = 0.8;

/** The scroll that shows a diagram point `offset` pixels from the canvas's top left corner at `zoom` */
export const erAnchoredScroll = (point: { x: number; y: number }, offset: { x: number; y: number }, zoom: number) => ({
  left: point.x * zoom - offset.x,
  top: point.y * zoom - offset.y,
});

/** The zoom (at most 100%) that shows every table and zone, and the diagram point to put at the top left */
export function erFitView(nodes: ERDiagramNode[], edges: ERDiagramEdge[], zones: ERDiagramZone[], viewWidth: number, viewHeight: number) {
  const boxes = [
    ...nodes.map((n) => ({ x: n.x, y: n.y, width: n.width || ER_NODE_W, height: erNodeHeight(n, edges) })),
    ...zones,
  ];
  if (boxes.length === 0) return null;
  const pad = 20;
  const x = Math.min(...boxes.map((b) => b.x)) - pad;
  const y = Math.min(...boxes.map((b) => b.y)) - pad;
  const width = Math.max(...boxes.map((b) => b.x + b.width)) + pad - x;
  const height = Math.max(...boxes.map((b) => b.y + b.height)) + pad - y;
  const zoom = Math.floor(Math.min(viewWidth / width, viewHeight / height) * 100) / 100;
  return { zoom: Math.min(1, Math.max(ER_ZOOM_MIN, zoom)), x, y };
}

export const erNodeHeight = (node: ERDiagramNode, edges: ERDiagramEdge[]) => {
  const v = erVisibleColumns(node, edges);
  return ER_HEADER_H + (v.columns.length + (v.canCollapse ? 1 : 0)) * ER_ROW_H + 2;
};

// Lays `nodes` out in rows of 3 after `keep`, whose positions stay as they are.
export function layoutErNodes(nodes: ERDiagramNode[], edges: ERDiagramEdge[], keep: ERDiagramNode[] = []): ERDiagramNode[] {
  const height = (n: ERDiagramNode) => erNodeHeight(n, edges);
  const all = [...keep, ...nodes];
  const colW = Math.max(ER_NODE_W, ...all.map((n) => n.width || ER_NODE_W));
  const rowTops = [20];
  for (let i = 0; i < all.length; i += 3) {
    rowTops.push(rowTops[rowTops.length - 1] + Math.max(...all.slice(i, i + 3).map(height)) + ER_GAP);
  }
  const placed = [...keep];
  return nodes.map((node, idx) => {
    const i = keep.length + idx;
    const x = 20 + (i % 3) * (colW + ER_GAP);
    let y = rowTops[Math.floor(i / 3)];
    const blocker = () =>
      placed.find(
        (p) =>
          x < p.x + (p.width || ER_NODE_W) &&
          p.x < x + (node.width || ER_NODE_W) &&
          y < p.y + height(p) &&
          p.y < y + height(node)
      );
    for (let hit = blocker(); hit; hit = blocker()) y = hit.y + height(hit) + ER_GAP;
    const next = { ...node, x, y };
    placed.push(next);
    return next;
  });
}

const ER_ARROW_LEN = 14;

const columnAnchorY = (node: ERDiagramNode, colName: string, edges: ERDiagramEdge[]): number => {
  // a linked column is always shown, so the line meets its row
  const idx = erVisibleColumns(node, edges).columns.findIndex((c) => c.name.toLowerCase() === colName.toLowerCase());
  return node.y + ER_HEADER_H + (idx >= 0 ? idx * ER_ROW_H + ER_ROW_H / 2 : ER_ROW_H / 2);
};

/** A line's place among the lines between the same two tables */
type ErSpread = { index: number; count: number };
const ALONE: ErSpread = { index: 0, count: 1 };

// By the height of the rows they join, so the lines do not cross needlessly; moving the tables does not change it
function erSpreads(nodes: ERDiagramNode[], edges: ERDiagramEdge[]): Map<ERDiagramEdge, ErSpread> {
  const byName = new Map(nodes.map((n) => [n.tableName, n]));
  const pairs = new Map<string, ERDiagramEdge[]>();
  for (const e of edges) {
    const key = JSON.stringify([e.sourceTable, e.targetTable].sort());
    pairs.set(key, [...(pairs.get(key) ?? []), e]);
  }
  const row = (table: string, col: string) => {
    const n = byName.get(table);
    return n ? columnAnchorY(n, col, edges) - n.y : 0;
  };
  const spreads = new Map<ERDiagramEdge, ErSpread>();
  for (const pair of pairs.values()) {
    if (pair.length === 1) continue;
    pair
      .map((e) => ({ e, rows: row(e.sourceTable, e.sourceColumn) + row(e.targetTable, e.targetColumn) }))
      .sort((a, b) => a.rows - b.rows)
      .forEach(({ e }, index) => spreads.set(e, { index, count: pair.length }));
  }
  return spreads;
}

/** The relationship line from a column of `src` to a column of `dst`: a cubic curve, as drawn */
export function computeErEdgeGeometry(
  src: ERDiagramNode,
  dst: ERDiagramNode,
  sourceColumn: string,
  targetColumn: string,
  edges: ERDiagramEdge[],
  spread: ErSpread = ALONE
) {
  const srcW = src.width || ER_NODE_W;
  const dstW = dst.width || ER_NODE_W;
  const y1 = columnAnchorY(src, sourceColumn, edges);
  const y2 = columnAnchorY(dst, targetColumn, edges);
  // lines between the same tables: 24 apart at the control points, which is 18 in the middle, where the labels are
  const shift = (spread.index - (spread.count - 1) / 2) * 24;
  let bow = shift;
  let x1: number, x2: number, c1x: number, c2x: number, labelX: number;
  if (src.x + srcW + 10 <= dst.x) {
    x1 = src.x + srcW;
    x2 = dst.x;
    const dx = Math.max(40, (x2 - x1) * 0.5);
    [c1x, c2x, labelX] = [x1 + dx, x2 - dx, (x1 + x2) / 2];
  } else if (dst.x + dstW + 10 <= src.x) {
    x1 = src.x;
    x2 = dst.x + dstW;
    const dx = Math.max(40, (x1 - x2) * 0.5);
    [c1x, c2x, labelX] = [x1 - dx, x2 + dx, (x1 + x2) / 2];
  } else {
    // one above the other: a loop out to the right; several share the room one takes, clear of the next column
    bow = 0;
    x1 = src.x + srcW;
    x2 = dst.x + dstW;
    const loopX = Math.max(x1, x2) + (48 * (spread.index + 1)) / spread.count;
    [c1x, c2x, labelX] = [loopX, loopX, loopX - 10];
  }
  // The curve ends in a straight piece as long as the arrowhead (8 x the 1.8 stroke), so the line meets the
  // middle of the arrow even between close tables, where the curve still bends near its end
  const endX = x2 + (c2x < x2 ? -ER_ARROW_LEN : ER_ARROW_LEN);
  const c1y = y1 + bow;
  const c2y = y2 + bow;
  const pathD = `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${endX} ${y2} L ${x2} ${y2}`;
  return { x1, y1, x2, y2, c1x, c1y, c2x, c2y, endX, pathD, labelX, labelY: (y1 + y2) / 2 - 6 + shift * 0.75 };
}

/** The lines to draw: those with both tables in the diagram */
export function erLines(nodes: ERDiagramNode[], edges: ERDiagramEdge[]) {
  const byName = new Map(nodes.map((n) => [n.tableName, n]));
  const spreads = erSpreads(nodes, edges);
  return edges.flatMap((edge) => {
    const src = byName.get(edge.sourceTable);
    const dst = byName.get(edge.targetTable);
    if (!src || !dst) return [];
    return [{ edge, g: computeErEdgeGeometry(src, dst, edge.sourceColumn, edge.targetColumn, edges, spreads.get(edge)) }];
  });
}

/** The background of a line's label (11px, centred on labelX). SVG does not measure text, so the width is a guess. */
export const erLabelBox = (g: { labelX: number; labelY: number }, text: string) => {
  const width = text.length * 6 + 8;
  return { x: g.labelX - width / 2, y: g.labelY - 11, width, height: 15 };
};

type Box = { x: number; y: number; w: number; h: number };
const boxOf = (n: ERDiagramNode, edges: ERDiagramEdge[]): Box => ({ x: n.x, y: n.y, w: n.width || ER_NODE_W, h: erNodeHeight(n, edges) });

type LinePoints = { pts: [number, number][]; minX: number; maxX: number; minY: number; maxY: number };

// Points along an edge's curve; null when one of its tables is not in the diagram
function edgePoints(
  edge: ERDiagramEdge,
  byName: Map<string, ERDiagramNode>,
  edges: ERDiagramEdge[],
  spread: ErSpread | undefined
): LinePoints | null {
  const src = byName.get(edge.sourceTable);
  const dst = byName.get(edge.targetTable);
  if (!src || !dst) return null;
  const g = computeErEdgeGeometry(src, dst, edge.sourceColumn, edge.targetColumn, edges, spread);
  const pts: [number, number][] = [];
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    pts.push([a * g.x1 + b * g.c1x + c * g.c2x + d * g.endX, a * g.y1 + b * g.c1y + c * g.c2y + d * g.y2]);
  }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { pts, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

// Small, so the loop of a line between two tables in one column does not count as crossing the column beside
const HIT_MARGIN = 3;
const crosses = (l: LinePoints, b: Box) =>
  // most lines are nowhere near the box
  l.maxX > b.x - HIT_MARGIN && l.minX < b.x + b.w + HIT_MARGIN && l.maxY > b.y - HIT_MARGIN && l.minY < b.y + b.h + HIT_MARGIN &&
  l.pts.some(([x, y]) => x > b.x - HIT_MARGIN && x < b.x + b.w + HIT_MARGIN && y > b.y - HIT_MARGIN && y < b.y + b.h + HIT_MARGIN);

/**
 * Moves tables that a relationship line runs across to the nearest clear place up, down or to a side.
 * A table moves only to where it overlaps no other table and fewer lines cross (its own lines included),
 * so the diagram never gets worse; the tables in `pinned` stay where they are.
 */
export function moveErNodesOffEdges(
  nodes: ERDiagramNode[],
  edges: ERDiagramEdge[],
  pinned: Set<string> = new Set()
): ERDiagramNode[] {
  if (edges.length === 0) return nodes;
  const byName = new Map(nodes.map((n) => [n.tableName, n]));
  const spreads = erSpreads(nodes, edges);
  const pointsOf = (e: ERDiagramEdge) => edgePoints(e, byName, edges, spreads.get(e));
  // every line where the tables are now; only a moved table's own lines change
  const points = new Map(edges.map((e) => [e, pointsOf(e)]));

  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const { tableName: name } of nodes) {
      if (pinned.has(name)) continue;
      const at = byName.get(name)!;
      const own = edges.filter((e) => e.sourceTable === name || e.targetTable === name);
      const otherLines = edges.filter((e) => !own.includes(e)).map((e) => points.get(e));
      const others = [...byName.values()].filter((n) => n.tableName !== name).map((n) => ({ name: n.tableName, box: boxOf(n, edges) }));
      // lines across the table, plus its own lines across other tables
      const crossings = (self: Box, ownPoints: (LinePoints | null)[]) => {
        let count = otherLines.filter((pts) => pts && crosses(pts, self)).length;
        own.forEach((e, i) => {
          const pts = ownPoints[i];
          if (pts) count += others.filter((o) => o.name !== e.sourceTable && o.name !== e.targetTable && crosses(pts, o.box)).length;
        });
        return count;
      };
      const before = crossings(boxOf(at, edges), own.map((e) => points.get(e)!));
      if (before === 0) continue;
      search: for (let step = 1; step <= 30; step++) {
        for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
          const moved = { ...at, x: at.x + dx * step * 20, y: at.y + dy * step * 20 };
          if ((dx && moved.x < 8) || (dy && moved.y < 8)) continue;
          const b = boxOf(moved, edges);
          if (others.some(({ box: o }) => b.x < o.x + o.w + 10 && o.x < b.x + b.w + 10 && b.y < o.y + o.h + 10 && o.y < b.y + b.h + 10)) continue;
          byName.set(name, moved);
          const ownPoints = own.map(pointsOf);
          if (crossings(b, ownPoints) < before) {
            own.forEach((e, i) => points.set(e, ownPoints[i]));
            changed = true;
            break search;
          }
          byName.set(name, at);
        }
      }
    }
    if (!changed) break;
  }
  return nodes.map((n) => byName.get(n.tableName)!);
}

// Zones: a light, a dark and a neutral theme all show these as a tinted area with a clear border
export const ER_ZONE_COLORS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6', '#ec4899', '#94a3b8'];

/** The rectangle between two corners, whichever way it was dragged */
export function erRectBetween(x1: number, y1: number, x2: number, y2: number) {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

/** The tables lying wholly inside a zone: they move with it */
export function erTablesInZone(zone: ERDiagramZone, nodes: ERDiagramNode[], edges: ERDiagramEdge[]): string[] {
  return nodes
    .filter(
      (n) =>
        n.x >= zone.x &&
        n.y >= zone.y &&
        n.x + (n.width || ER_NODE_W) <= zone.x + zone.width &&
        n.y + erNodeHeight(n, edges) <= zone.y + zone.height
    )
    .map((n) => n.tableName);
}

/** Tables inside any zone: lines do not push them out of it */
export function erTablesInZones(zones: ERDiagramZone[] | undefined, nodes: ERDiagramNode[], edges: ERDiagramEdge[]): Set<string> {
  return new Set((zones ?? []).flatMap((z) => erTablesInZone(z, nodes, edges)));
}

/** The same drawing: tables, relationships and zones. Showing all columns of a table is a view choice and does not count. */
export function sameErModel(a: ERDiagramModel | null, b: ERDiagramModel | null): boolean {
  if (a === b) return true;
  const drawing = (m: ERDiagramModel | null) =>
    JSON.stringify([(m?.nodes ?? []).map((n) => ({ ...n, expanded: undefined })), m?.edges ?? [], m?.zones ?? []]);
  return drawing(a) === drawing(b);
}
