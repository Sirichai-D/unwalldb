/** ER Model: tables moved off relationship lines, sideways too */
import { describe, it, expect } from 'vitest';
import { erNodeHeight, erTablesInZones, layoutErNodes, moveErNodesOffEdges } from '../../src/renderer/components/phase6/er-layout';
import type { ERDiagramEdge, ERDiagramNode, ERDiagramZone } from '../../src/shared/types/phase6';

const node = (tableName: string, x: number, y: number, rows = 1): ERDiagramNode => ({
  tableName,
  x,
  y,
  width: 210,
  height: 80,
  expanded: true,
  columns: Array.from({ length: rows }, (_, i) => ({ name: i ? `c${i}` : 'id', type: 'INT', isPrimaryKey: !i, isForeignKey: false, nullable: false })),
});
const edge = (sourceTable: string, targetTable: string): ERDiagramEdge => ({
  id: `${sourceTable}-${targetTable}`,
  constraintName: 'fk',
  sourceTable,
  sourceColumn: 'id',
  targetTable,
  targetColumn: 'id',
  relationType: '1:N',
});
const at = (nodes: ERDiagramNode[], name: string) => {
  const n = nodes.find((m) => m.tableName === name)!;
  return [n.x, n.y];
};
const overlaps = (nodes: ERDiagramNode[]) =>
  nodes.flatMap((a, i) =>
    nodes
      .slice(i + 1)
      .filter((b) => a.x < b.x + 210 && b.x < a.x + 210 && a.y < b.y + erNodeHeight(b, []) && b.y < a.y + erNodeHeight(a, []))
      .map((b) => `${a.tableName}/${b.tableName}`)
  );

// a above c: their line loops out to x = 266 on the right, through b
const stacked = [node('a', 20, 20), node('c', 20, 400), node('b', 240, 200)];
const line = [edge('a', 'c')];

describe('moveErNodesOffEdges sideways', () => {
  it('takes the smaller move: 40 to the right, not far up or down', () => {
    expect(at(moveErNodesOffEdges(stacked, line, new Set(['a', 'c'])), 'b')).toEqual([280, 200]);
  });

  it('moves a table sideways when there is no room above or below it', () => {
    const nodes = [...stacked, node('up', 240, 20, 5), node('down', 240, 270, 24)];
    const out = moveErNodesOffEdges(nodes, line, new Set(['a', 'c', 'up', 'down']));
    expect(at(out, 'b')).toEqual([280, 200]);
    expect(overlaps(out)).toEqual([]);
  });

  it('still moves up or down when that is the smaller move', () => {
    const out = moveErNodesOffEdges([node('a', 20, 20), node('b', 270, 20), node('c', 520, 20)], line);
    expect(at(out, 'b')).toEqual([270, 80]);
  });

  it('does not push a table out of its zone', () => {
    const zone: ERDiagramZone = { id: 'z', label: 'Z', shape: 'rect', color: '#3b82f6', x: 235, y: 190, width: 220, height: 80 };
    // b first: it is the first that could move
    const nodes = [stacked[2], stacked[0], stacked[1]];
    expect(at(moveErNodesOffEdges(nodes, line), 'b')).toEqual([280, 200]);
    const pinned = erTablesInZones([zone], nodes, line);
    expect([...pinned]).toEqual(['b']);
    expect(at(moveErNodesOffEdges(nodes, line, pinned), 'b')).toEqual([240, 200]);
  });

  it('never makes tables overlap', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (let round = 0; round < 15; round++) {
      const names = Array.from({ length: 14 }, (_, i) => `t${i}`);
      const edges = Array.from({ length: 18 }, () => edge(names[random(14)], names[random(14)]));
      const nodes = layoutErNodes(names.map((n) => node(n, 0, 0, 1 + random(8))), edges);
      expect(overlaps(moveErNodesOffEdges(nodes, edges))).toEqual([]);
    }
  });
});
