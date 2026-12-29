import { describe, it, expect } from 'vitest';
import { sameErModel } from '../../src/renderer/components/phase6/er-layout';
import type { ERDiagramModel } from '../../src/shared/types/phase6';

const model = (patch: Partial<ERDiagramModel> = {}): ERDiagramModel => ({
  success: true,
  database: 'main',
  dialect: 'sqlite',
  nodes: [
    { tableName: 'a', x: 20, y: 20, width: 210, height: 80, columns: [{ name: 'id', type: 'INT', isPrimaryKey: true, isForeignKey: false, nullable: false }] },
  ],
  edges: [],
  ddlScript: '',
  executionTimeMs: 1,
  ...patch,
});
const zone = { id: 'z', shape: 'rect' as const, color: '#3b82f6', x: 0, y: 0, width: 50, height: 50, label: 'Z' };
const edge = { id: 'e', constraintName: 'fk', sourceTable: 'a', sourceColumn: 'id', targetTable: 'b', targetColumn: 'id', relationType: '1:N' as const };

describe('sameErModel', () => {
  it('is true for a copy, whatever is not part of the drawing', () => {
    expect(sameErModel(model(), JSON.parse(JSON.stringify(model())))).toBe(true);
    expect(sameErModel(model(), model({ executionTimeMs: 99, ddlScript: 'x' }))).toBe(true);
    expect(sameErModel(model(), model({ zones: [] }))).toBe(true);
  });

  it('does not count showing all columns of a table', () => {
    const shown = model();
    shown.nodes = [{ ...shown.nodes[0], expanded: true }];
    expect(sameErModel(model(), shown)).toBe(true);
    shown.nodes = [{ ...shown.nodes[0], expanded: false }];
    expect(sameErModel(model(), shown)).toBe(true);
  });

  it('is false when a table is moved, changed, added or removed', () => {
    const [a] = model().nodes;
    expect(sameErModel(model(), model({ nodes: [{ ...a, x: 21 }] }))).toBe(false);
    expect(sameErModel(model(), model({ nodes: [{ ...a, columns: [] }] }))).toBe(false);
    expect(sameErModel(model(), model({ nodes: [a, { ...a, tableName: 'b' }] }))).toBe(false);
    expect(sameErModel(model(), model({ nodes: [] }))).toBe(false);
  });

  it('is false when a relationship or a zone differs', () => {
    expect(sameErModel(model(), model({ edges: [edge] }))).toBe(false);
    expect(sameErModel(model(), model({ zones: [zone] }))).toBe(false);
    expect(sameErModel(model({ zones: [zone] }), model({ zones: [{ ...zone, label: 'Y' }] }))).toBe(false);
  });

  it('takes no diagram as an empty one', () => {
    expect(sameErModel(null, null)).toBe(true);
    expect(sameErModel(null, model({ nodes: [] }))).toBe(true);
    expect(sameErModel(null, model())).toBe(false);
  });
});
