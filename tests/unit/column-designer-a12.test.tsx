/** A12: the designer leaves case-sensitive type names alone, and typed defaults are not taken as server SQL */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ColumnDesigner } from '../../src/renderer/components/designer/ColumnDesigner';
import { IndexesDesigner } from '../../src/renderer/components/designer/IndexesDesigner';
import type { TableColumnDefinition, TableIndexDefinition } from '../../src/shared/types/designer';

const column = (extra: Partial<TableColumnDefinition>): TableColumnDefinition => ({
  name: 'c', type: 'text', notNull: false, primaryKey: false, ...extra,
});

describe('ColumnDesigner', () => {
  it.each(['"Mood"', 'app."Mood"[]', 'character varying(5)[]'])('shows the type %s as it is', (type) => {
    render(<ColumnDesigner columns={[column({ type })]} onChange={() => {}} dialect="postgres" />);
    expect((screen.getByTestId('col-type-0') as HTMLSelectElement).value).toBe(type);
  });

  it('still matches a listed type whatever its case', () => {
    render(<ColumnDesigner columns={[column({ type: 'text' })]} onChange={() => {}} dialect="postgres" />);
    expect((screen.getByTestId('col-type-0') as HTMLSelectElement).value).toBe('TEXT');
  });

  it('forgets that a default came from the server once it is edited', () => {
    const onChange = vi.fn();
    const columns = [column({ defaultValue: 'now()', defaultIsExpression: true })];
    render(<ColumnDesigner columns={columns} onChange={onChange} dialect="postgres" />);
    fireEvent.change(screen.getByTestId('col-default-0'), { target: { value: 'hello' } });
    expect(onChange.mock.calls[0][0][0]).toMatchObject({ defaultValue: 'hello' });
    expect(onChange.mock.calls[0][0][0].defaultIsExpression).toBeUndefined();
  });
});

describe('IndexesDesigner columns', () => {
  const edit = (columns: TableIndexDefinition['columns'], text: string) => {
    const onChange = vi.fn();
    render(
      <IndexesDesigner indexes={[{ name: 'i', type: 'NORMAL', columns }]} onChange={onChange} availableColumns={['a', 'b']} />
    );
    fireEvent.change(screen.getByTestId('idx-cols-0'), { target: { value: text } });
    return onChange.mock.calls[0][0][0].columns;
  };

  it('keeps the prefix and direction of the columns already there when one is added', () => {
    const existing = { name: 'a', order: 'DESC' as const, prefixLength: 10 };
    expect(edit([existing], 'a, b')).toEqual([existing, { name: 'b', order: 'ASC' }]);
  });

  it("does not split an expression at its own commas", () => {
    const existing = { name: "(coalesce(a, ')'))", order: 'ASC' as const, expression: true };
    expect(edit([existing], "(coalesce(a, ')')), b")).toEqual([existing, { name: 'b', order: 'ASC' }]);
  });
});
