/** E3: Copy as INSERT quotes names with the shared rule, and a PostgreSQL schema on its own. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { GridContextMenu } from '../../src/renderer/components/grid/GridContextMenu';

function insertFor(dialect: any, tableName: string, column: string): string {
  const writeText = vi.fn();
  Object.assign(navigator, { clipboard: { writeText } });
  render(
    <GridContextMenu
      position={{ x: 0, y: 0, rowIndex: 0, columnName: column, cellValue: 1, row: { [column]: 1 } }}
      onClose={() => {}}
      tableName={tableName}
      dialect={dialect}
      columns={[{ name: column, type: 'int' } as any]}
    />
  );
  fireEvent.click(screen.getByTestId('menu-copy-insert'));
  cleanup();
  return writeText.mock.calls[0][0];
}

describe('E3 Copy as INSERT names', () => {
  it('escapes a quote inside a name', () => {
    expect(insertFor('sqlite', 'a"b', 'c"d')).toBe('INSERT INTO "a""b" ("c""d") VALUES (1);');
    expect(insertFor('mysql', 'a`b', 'c`d')).toBe('INSERT INTO `a``b` (`c``d`) VALUES (1);');
  });

  it('quotes a PostgreSQL schema and table apart', () => {
    expect(insertFor('postgres', 'sales.orders', 'id')).toBe('INSERT INTO "sales"."orders" ("id") VALUES (1);');
  });

  it('leaves a dot inside a name on the other dialects', () => {
    expect(insertFor('mysql', 'a.b', 'id')).toBe('INSERT INTO `a.b` (`id`) VALUES (1);');
  });
});
