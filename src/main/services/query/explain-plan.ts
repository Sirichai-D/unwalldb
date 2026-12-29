/**
 * Explain as a tree: a server's plan output as flat nodes linked by `parentId`, parents first, with
 * each node's share of the cost, and the few hints that can be drawn from it.
 */
import type { ExplainPlanNode } from '@shared/types/query';
import type { IDatabaseAdapter } from '@shared/types/connection';
import { maskSql } from '../../../shared/sql/statement-splitter';

/** A table is worth a hint from this many rows, when the filter keeps at most this part of them */
const BIG_TABLE_ROWS = 1000;
const SELECTIVE = 0.1;
/** Estimated and actual rows are reported when this many times, and this many rows, apart */
const ROWS_FACTOR = 10;
const ROWS_GAP = 100;
const MAX_HINTS = 3;

const num = (value: unknown): number | undefined =>
  value === undefined || value === null || Number.isNaN(Number(value)) ? undefined : Number(value);

/** The plan's JSON; null for anything else, such as a plan in text */
function planJson(rows: Record<string, any>[]): any {
  const value = Object.values(rows[0] ?? {})[0];
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function withShares(nodes: ExplainPlanNode[]): ExplainPlanNode[] {
  const total = nodes.reduce((sum, node) => sum + (node.ownCost ?? 0), 0);
  if (total > 0) for (const node of nodes) node.costShare = (node.ownCost ?? 0) / total;
  return nodes;
}

/** `EXPLAIN (FORMAT JSON)`: a node's own cost is its total without its children's */
export function parsePostgresPlan(rows: Record<string, any>[]): ExplainPlanNode[] | null {
  const json = planJson(rows);
  if (!json?.[0]?.Plan) return null;

  const nodes: ExplainPlanNode[] = [];
  const walk = (plan: any, parentId?: number) => {
    const { Plans = [], ...raw } = plan;
    const id = nodes.length;
    const childCost = Plans.reduce((sum: number, child: any) => sum + (child['Total Cost'] ?? 0), 0);
    nodes.push({
      id,
      parentId,
      operation: [raw['Node Type'], raw['Subplan Name'] && `(${raw['Subplan Name']})`].filter(Boolean).join(' '),
      target: raw['Relation Name'] ?? raw['Index Name'] ?? raw['CTE Name'],
      isFullScan: raw['Node Type'] === 'Seq Scan',
      rows: num(raw['Plan Rows']),
      cost: num(raw['Total Cost']),
      ownCost: Math.max(0, (raw['Total Cost'] ?? 0) - childCost),
      actualRows: num(raw['Actual Rows']),
      loops: num(raw['Actual Loops']),
      actualTimeMs: num(raw['Actual Total Time']),
      extra: raw.Filter ?? raw['Index Cond'] ?? raw['Hash Cond'] ?? raw['Join Filter'],
      raw,
    });
    for (const child of Plans) walk(child, id);
  };
  walk(json[0].Plan);
  return withShares(nodes);
}

const MYSQL_STEPS: Record<string, string> = {
  nested_loop: 'Nested loop',
  ordering_operation: 'Order',
  grouping_operation: 'Group',
  duplicates_removal: 'Distinct',
  windowing: 'Window',
  union_result: 'Union',
  materialized_from_subquery: 'Materialize',
};

/** `EXPLAIN FORMAT=JSON` (the first version of it); null for any other shape */
export function parseMysqlJson(rows: Record<string, any>[]): ExplainPlanNode[] | null {
  const json = planJson(rows);
  if (!json?.query_block) return null;

  const nodes: ExplainPlanNode[] = [];
  const add = (node: Omit<ExplainPlanNode, 'id' | 'isFullScan'> & { isFullScan?: boolean }) => {
    nodes.push({ isFullScan: false, ...node, id: nodes.length });
    return nodes.length - 1;
  };
  // `join` carries the cost of a nested loop so far: a table adds the step to its prefix_cost
  const walk = (value: any, parentId: number | undefined, spent: { own: number }, join?: { prefix: number }) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, parentId, spent, join);
      return;
    }
    for (const [key, inner] of Object.entries<any>(value)) {
      if (key === 'cost_info' || !inner || typeof inner !== 'object') continue;
      if (key === 'query_block') {
        const cost = num(inner.cost_info?.query_cost);
        const id = add({
          parentId,
          operation: `Query block${inner.select_id ? ` #${inner.select_id}` : ''}`,
          cost,
          extra: inner.message,
          raw: { select_id: inner.select_id, cost_info: inner.cost_info },
        });
        const block = { own: 0 };
        walk(inner, id, block);
        // what the block costs beyond its tables and sorts
        nodes[id].ownCost = Math.max(0, (cost ?? 0) - block.own);
      } else if (key === 'table' && inner.table_name) {
        const cost = num(inner.cost_info?.prefix_cost);
        const ownCost = cost === undefined ? undefined : Math.max(0, cost - (join?.prefix ?? 0));
        if (join && cost !== undefined) join.prefix = cost;
        spent.own += ownCost ?? 0;
        const id = add({
          parentId,
          operation: `${inner.access_type === 'ALL' ? 'Table scan' : 'Table access'} (${inner.access_type ?? '-'})`,
          target: inner.table_name,
          isFullScan:
            inner.access_type === 'ALL' && !inner.table_name.startsWith('<') && !inner.materialized_from_subquery,
          // MariaDB calls it `rows`
          rows: num(inner.rows_examined_per_scan ?? inner.rows),
          cost,
          ownCost,
          extra: inner.attached_condition ?? (inner.key ? `key: ${inner.key}` : undefined),
          raw: inner,
        });
        walk(inner, id, spent);
      } else if (MYSQL_STEPS[key]) {
        const sort = num(inner.cost_info?.sort_cost);
        spent.own += sort ?? 0;
        const id = add({ parentId, operation: MYSQL_STEPS[key], ownCost: sort, cost: sort, raw: {} });
        walk(inner, id, spent, key === 'nested_loop' ? { prefix: 0 } : undefined);
      } else {
        walk(inner, parentId, spent, join);
      }
    }
  };
  walk(json, undefined, { own: 0 });
  return withShares(nodes);
}

/** `EXPLAIN ANALYZE` of MySQL, which is indented text only; null when a line is not understood */
export function parseMysqlTree(rows: Record<string, any>[]): ExplainPlanNode[] | null {
  const text = String(Object.values(rows[0] ?? {})[0] ?? '');
  const n = '([\\d.]+(?:e[+-]?\\d+)?)';
  const estimate = new RegExp(`\\(cost=(?:${n}\\.\\.)?${n} rows=${n}\\)`);
  const actual = new RegExp(`\\(actual time=${n}\\.\\.${n} rows=${n} loops=(\\d+)\\)`);

  const nodes: ExplainPlanNode[] = [];
  const open: { indent: number; id: number }[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const match = /^( *)-> (.*)$/.exec(line);
    if (!match) return null;
    const [, indent, rest] = match;
    while (open.length && open[open.length - 1].indent >= indent.length) open.pop();
    const cost = estimate.exec(rest);
    const real = actual.exec(rest);
    const operation = rest.replace(/\s+\((?:cost=|actual time=|never executed).*$/, '');
    const target = /\b(?:scan|lookup|search) (?:on|using \S+ on) (\S+)/i.exec(operation)?.[1];
    const id = nodes.length;
    nodes.push({
      id,
      parentId: open[open.length - 1]?.id,
      operation,
      target,
      isFullScan: /^Table scan on (?!<)/.test(operation),
      rows: num(cost?.[3]),
      cost: num(cost?.[2]),
      actualRows: num(real?.[3]),
      loops: /\(never executed\)/.test(rest) ? 0 : num(real?.[4]),
      actualTimeMs: num(real?.[2]),
      raw: { line: rest },
    });
    open.push({ indent: indent.length, id });
  }
  if (!nodes.length) return null;

  const childCost = new Map<unknown, number>();
  for (const node of [...nodes].reverse()) {
    const below = childCost.get(node.id) ?? 0;
    node.ownCost = Math.max(0, (node.cost ?? 0) - below);
    childCost.set(node.parentId, (childCost.get(node.parentId) ?? 0) + (node.cost ?? below));
  }
  return withShares(nodes);
}

interface FilteredScan {
  /** The table's name in the plan: PostgreSQL's real name, MySQL's alias */
  name: string;
  alias: string;
  schema?: string;
  column: string;
  castToText: boolean;
}

const CONSTANT = String.raw`(?:'(?:[^'\\]|''|\\.)*'(?:::[a-z ]+)?|-?\d+(?:\.\d+)?|\$\d+)`;
const unquote = (name: string) => name.replace(/^["`]|["`]$/g, '');

/** A scan of a whole table filtered by one plain comparison of its column with a constant */
function filteredScan(dialect: 'mysql' | 'postgres', node: ExplainPlanNode): FilteredScan | null {
  if (!node.isFullScan) return null;
  if (dialect === 'mysql') {
    const condition = String(node.raw.attached_condition ?? '');
    const match = new RegExp(
      String.raw`^\(\`([^\`]+)\`\.\`([^\`]+)\`\.\`([^\`]+)\` (?:=|<|>|<=|>=) ${CONSTANT}\)$`
    ).exec(condition);
    if (!match || match[2] !== node.target) return null;
    return { name: match[2], alias: match[2], schema: match[1], column: match[3], castToText: false };
  }
  const name = node.raw['Relation Name'];
  const column = String.raw`(?:(?:\w+|"[^"]+")\.)?(\w+|"[^"]+")`;
  const match = new RegExp(String.raw`^\((?:\(${column}\)::text|${column}) (?:=|<|>|<=|>=) ${CONSTANT}\)$`).exec(
    String(node.raw.Filter ?? '')
  );
  if (!name || !match) return null;
  return {
    name,
    alias: node.raw.Alias ?? name,
    schema: node.raw.Schema,
    column: unquote(match[1] ?? match[2]),
    castToText: match[1] !== undefined,
  };
}

/** The tables `alias` may stand for in the statement: MySQL's plan gives only the alias */
function tablesNamed(sql: string, alias: string): string[] {
  const code = maskSql(sql, 'mysql', false).replace(/`/g, ' ');
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const aliased = [...code.matchAll(new RegExp(`(?:\\bFROM|\\bJOIN|,)\\s+(\\w+)\\s+(?:AS\\s+)?${escaped}\\b`, 'gi'))];
  return aliased.length ? [...new Set(aliased.map((m) => m[1]))] : [alias];
}

async function columnHint(
  dialect: 'mysql' | 'postgres',
  node: ExplainPlanNode,
  adapter: IDatabaseAdapter,
  sql: string
): Promise<string | null> {
  const scan = filteredScan(dialect, node);
  if (!scan) return null;
  let rows: number;
  if (dialect === 'mysql') {
    rows = node.rows ?? 0;
    if (rows < BIG_TABLE_ROWS || Number(node.raw.filtered) > SELECTIVE * 100) return null;
    const tables = tablesNamed(sql, scan.alias);
    if (tables.length !== 1) return null;
    const [found] = (
      await adapter.query<any>(
        `SELECT COUNT(*) AS columns_found, (SELECT COUNT(*) FROM information_schema.statistics
           WHERE table_schema = ? AND table_name = ? AND column_name = ? AND seq_in_index = 1) AS indexes_found
         FROM information_schema.columns WHERE table_schema = ? AND table_name = ? AND column_name = ?`,
        [scan.schema, tables[0], scan.column, scan.schema, tables[0], scan.column]
      )
    ).rows;
    if (!Number(found?.columns_found) || Number(found?.indexes_found)) return null;
  } else {
    const [found] = (
      await adapter.query<any>(
        `SELECT c.reltuples, t.typname,
           EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indkey[0] = a.attnum) AS indexed
         FROM pg_class c
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = $3
         JOIN pg_type t ON t.oid = a.atttypid
         WHERE c.oid = to_regclass(CASE WHEN $1::text IS NULL THEN quote_ident($2) ELSE format('%I.%I', $1::text, $2) END)`,
        [scan.schema ?? null, scan.name, scan.column]
      )
    ).rows;
    rows = Math.round(Number(found?.reltuples ?? -1));
    if (!found || found.indexed || rows < BIG_TABLE_ROWS || (node.rows ?? rows) > rows * SELECTIVE) return null;
    // only a varchar column is compared as text without the user writing the cast
    if (scan.castToText && found.typname !== 'varchar') return null;
  }
  return `Reads all ~${rows} rows of ${scan.name}; an index on column "${scan.column}" may help`;
}

/** Nodes whose estimate was far off, taking the lowest one where it starts */
function estimateHints(nodes: ExplainPlanNode[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const limited = (node: ExplainPlanNode): boolean => {
    const parent = byId.get(node.parentId);
    return !!parent && (/^Limit\b/i.test(parent.operation) || limited(parent));
  };
  const off = nodes.filter(({ rows, actualRows, loops }) => {
    if (rows === undefined || actualRows === undefined || !loops) return false;
    const [low, high] = [Math.min(rows, actualRows), Math.max(rows, actualRows)];
    return high - low >= ROWS_GAP && high >= ROWS_FACTOR * Math.max(low, 1);
  });
  const count = (n: number) => Math.round(n).toLocaleString('en-US');
  return off
    .filter((node) => !limited(node) && !off.some((child) => child.parentId === node.id))
    .map(
      (node) =>
        `Estimated ${count(node.rows!)} row${Math.round(node.rows!) === 1 ? '' : 's'}, got ${count(node.actualRows!)} ` +
        `(${node.operation}${node.target && !node.operation.includes(node.target) ? ` on ${node.target}` : ''}); ` +
        `table statistics may be out of date`
    );
}

export async function planHints(
  dialect: 'mysql' | 'postgres',
  nodes: ExplainPlanNode[],
  adapter: IDatabaseAdapter,
  sql: string
): Promise<string[]> {
  const hints = estimateHints(nodes);
  for (const node of nodes) {
    if (hints.length >= MAX_HINTS) break;
    // the plan stands without its hints
    const hint = await columnHint(dialect, node, adapter, sql).catch(() => null);
    if (hint && !hints.includes(hint)) hints.push(hint);
  }
  return hints.slice(0, MAX_HINTS);
}
