import type { DatabaseDialect } from '@shared/types/connection';
import type { TableFilterRule } from '@shared/types/table';

export const ALLOWED_FILTER_OPERATORS = new Set([
  '=', '!=', '<', '<=', '>', '>=', 'LIKE', 'ILIKE', 'NOT LIKE', 'CONTAINS', 'IN', 'NOT IN', 'IS NULL', 'IS NOT NULL'
]);

function quoteColumn(dialect: DatabaseDialect, identifier: string): string {
  if (dialect === 'mysql') return `\`${identifier.replace(/`/g, '``')}\``;
  return `"${identifier.replace(/"/g, '""')}"`;
}

function placeholder(dialect: DatabaseDialect, index: number): string {
  return dialect === 'postgres' ? `$${index}` : '?';
}

/**
 * Turns grid filter rules into WHERE conditions with bound parameters.
 * Used by the grid and by Export so both select the same rows.
 */
export function buildFilterWhere(
  dialect: DatabaseDialect,
  filters: TableFilterRule[] | undefined,
  startIndex = 1
): { clauses: string[]; params: any[]; nextIndex: number } {
  const clauses: string[] = [];
  const params: any[] = [];
  let paramIndex = startIndex;

  for (const filter of filters ?? []) {
    if (filter.enabled === false) continue;
    const opUpper = String(filter.operator || '').trim().toUpperCase();
    if (!ALLOWED_FILTER_OPERATORS.has(opUpper)) continue;

    const colQuoted = quoteColumn(dialect, filter.column);

    if (opUpper === 'IS NULL' || (opUpper === '=' && filter.value === null)) {
      clauses.push(`${colQuoted} IS NULL`);
    } else if (opUpper === 'IS NOT NULL' || (opUpper === '!=' && filter.value === null)) {
      clauses.push(`${colQuoted} IS NOT NULL`);
    } else if (opUpper === 'IN' || opUpper === 'NOT IN') {
      const list = Array.isArray(filter.value)
        ? filter.value
        : String(filter.value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (list.length > 0) {
        const inPlaceholders = list.map(() => placeholder(dialect, paramIndex++)).join(', ');
        clauses.push(`${colQuoted} ${opUpper} (${inPlaceholders})`);
        params.push(...list);
      }
    } else if (opUpper === 'LIKE' || opUpper === 'CONTAINS' || opUpper === 'NOT LIKE') {
      const valStr = String(filter.value ?? '');
      const pattern = valStr.includes('%') ? valStr : `%${valStr}%`;
      const op = opUpper === 'NOT LIKE' ? 'NOT LIKE' : dialect === 'postgres' ? 'ILIKE' : 'LIKE';
      clauses.push(`${colQuoted} ${op} ${placeholder(dialect, paramIndex++)}`);
      params.push(pattern);
    } else {
      clauses.push(`${colQuoted} ${opUpper} ${placeholder(dialect, paramIndex++)}`);
      params.push(filter.value);
    }
  }

  return { clauses, params, nextIndex: paramIndex };
}
