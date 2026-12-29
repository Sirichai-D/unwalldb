/**
 * Lightweight SQL Autocomplete / IntelliSense Catalog & Context Engine.
 * Works on one statement: the editor finds it, so the whole document is never scanned here.
 */
import type { DatabaseDialect } from '../../../shared/types/connection';
import { maskSql, toSplitDialect } from '../../../shared/sql/statement-splitter';
import { findTableName, NAME, tableRefs, unquote, type SqlTableRef } from '../../../shared/sql/table-refs';

export { findTableName, type SqlTableRef };

export type SqlSuggestionKind = 'table' | 'view' | 'column' | 'function' | 'keyword' | 'snippet';

export interface SqlSuggestionItem {
  label: string;
  /** For a snippet, a CodeMirror template with ${fields} */
  insertText: string;
  cursorOffset?: number;
  kind: SqlSuggestionKind;
  detail: string;
}

export interface SqlAutocompleteContext {
  token: string;
  /** Offset in the statement; the token ends at the cursor */
  tokenStart: number;
  tablePrefix?: string;
  /**
   * table: after FROM and the like; column: in an expression; start: nothing before the token;
   * alias: where a new name is made up, after AS or a table name
   */
  clauseContext: 'table' | 'column' | 'start' | 'alias' | 'general';
  refs: SqlTableRef[];
}

export interface SqlCatalog {
  tables: string[];
  views: string[];
  columnsByTable: Record<string, string[]>;
}

const fn = (name: string, args: string, about = ''): SqlSuggestionItem => ({
  label: name,
  insertText: `${name}()`,
  // between the parentheses, when it takes anything
  cursorOffset: args ? -1 : 0,
  kind: 'function',
  detail: `${name}(${args})${about && ` — ${about}`}`,
});

const COMMON_FUNCTIONS = [
  fn('COUNT', 'expr', 'Count rows'),
  fn('SUM', 'expr', 'Total sum'),
  fn('AVG', 'expr', 'Average value'),
  fn('MIN', 'expr', 'Minimum value'),
  fn('MAX', 'expr', 'Maximum value'),
  fn('COALESCE', 'a, b, ...', 'First non-NULL'),
  fn('NULLIF', 'a, b'),
  fn('LOWER', 'str', 'Lowercase string'),
  fn('UPPER', 'str', 'Uppercase string'),
  fn('TRIM', 'str', 'Trim whitespace'),
  fn('REPLACE', 'str, from, to'),
  fn('LENGTH', 'str', 'String length'),
  fn('ABS', 'num', 'Absolute value'),
  fn('ROUND', 'num, decimals'),
  fn('CAST', 'expr AS type'),
  ...[
    ['ROW_NUMBER() OVER ()', 'Window row number'],
    ['RANK() OVER ()', 'Window rank'],
    ['DENSE_RANK() OVER ()', 'Window dense rank'],
  ].map(([text, detail]): SqlSuggestionItem => ({ label: text, insertText: text, cursorOffset: -1, kind: 'function', detail })),
];

const MYSQL_FUNCTIONS = [
  fn('CONCAT', 'a, b, ...', 'Concatenate strings'),
  fn('SUBSTRING', 'str, pos, len'),
  fn('FLOOR', 'num'),
  fn('CEIL', 'num'),
  fn('IFNULL', 'expr, fallback'),
  fn('GROUP_CONCAT', 'expr', 'Concatenate group values'),
  fn('NOW', '', 'Current timestamp'),
  fn('CURDATE', '', 'Current date'),
  fn('DATE_FORMAT', 'date, format'),
  fn('DATEDIFF', 'date1, date2'),
  fn('DATE_ADD', 'date, INTERVAL n unit'),
  fn('TIMESTAMPDIFF', 'unit, dt1, dt2'),
  fn('YEAR', 'date', 'Extract year'),
  fn('MONTH', 'date', 'Extract month'),
  fn('DAY', 'date', 'Extract day'),
  fn('JSON_EXTRACT', 'doc, path'),
];

const POSTGRES_FUNCTIONS: SqlSuggestionItem[] = [
  fn('concat', 'a, b, ...', 'Concatenate strings'),
  fn('substring', 'str, pos, len'),
  fn('floor', 'num'),
  fn('ceil', 'num'),
  fn('string_agg', 'expr, separator', 'Concatenate group values'),
  fn('array_agg', 'expr'),
  fn('to_char', 'value, format'),
  fn('date_trunc', 'field, timestamp'),
  fn('extract', 'field FROM source'),
  fn('age', 'timestamp, timestamp'),
  fn('now', '', 'Current timestamp'),
  { label: 'current_date', insertText: 'current_date', kind: 'function', detail: 'Current date' },
  fn('jsonb_build_object', 'key, value, ...'),
  fn('jsonb_agg', 'expr'),
  fn('jsonb_set', 'target, path, value'),
  fn('jsonb_extract_path_text', 'doc, key, ...'),
  fn('generate_series', 'start, stop, step'),
];

const SQLITE_FUNCTIONS = [
  fn('concat', 'a, b, ...', 'Concatenate strings'),
  fn('substr', 'str, pos, len'),
  fn('floor', 'num'),
  fn('ceil', 'num'),
  fn('ifnull', 'expr, fallback'),
  fn('group_concat', 'expr, separator', 'Concatenate group values'),
  fn('date', 'value, modifier, ...'),
  fn('datetime', 'value, modifier, ...'),
  fn('strftime', 'format, value'),
  fn('julianday', 'value'),
  fn('json_extract', 'doc, path'),
  fn('total', 'expr', 'Sum as a float'),
];

export function sqlFunctions(dialect: DatabaseDialect): SqlSuggestionItem[] {
  const own = dialect === 'postgres' ? POSTGRES_FUNCTIONS : dialect === 'sqlite' ? SQLITE_FUNCTIONS : MYSQL_FUNCTIONS;
  return [...COMMON_FUNCTIONS, ...own];
}

const keyword = (kw: string): SqlSuggestionItem => ({
  label: kw,
  insertText: kw,
  kind: 'keyword',
  detail: 'SQL Keyword',
});

const STATEMENT_KEYWORDS = [
  'SELECT',
  'INSERT INTO',
  'UPDATE',
  'DELETE FROM',
  'CREATE TABLE',
  'ALTER TABLE',
  'DROP TABLE',
].map(keyword);

const CLAUSE_KEYWORDS = [
  'FROM',
  'WHERE',
  'LEFT JOIN',
  'INNER JOIN',
  'RIGHT JOIN',
  'ON',
  'GROUP BY',
  'ORDER BY',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'VALUES',
  'SET',
  'DISTINCT',
  'UNION ALL',
  'CASE WHEN',
  'EXISTS',
  'BETWEEN',
  'LIKE',
  'IN',
  'IS NULL',
  'IS NOT NULL',
  'ASC',
  'DESC',
].map(keyword);

const snippet = (label: string, insertText: string): SqlSuggestionItem => ({
  label,
  insertText,
  kind: 'snippet',
  detail: 'Snippet (Tab moves to the next field)',
});

const STATEMENT_SNIPPETS = [
  snippet('SELECT … FROM … WHERE', 'SELECT ${columns}\nFROM ${table}\nWHERE ${condition};'),
  snippet('INSERT INTO … VALUES', 'INSERT INTO ${table} (${columns})\nVALUES (${values});'),
  snippet('UPDATE … SET … WHERE', 'UPDATE ${table}\nSET ${column} = ${value}\nWHERE ${condition};'),
];
const CASE_SNIPPET = snippet('CASE WHEN … END', 'CASE WHEN ${condition} THEN ${result} ELSE ${other} END');

const TABLE_CLAUSE_KEYWORDS = new Set(['FROM', 'JOIN', 'UPDATE', 'INTO', 'TABLE']);
const COLUMN_CLAUSES = new Set(['SELECT', 'WHERE', 'ON', 'GROUP BY', 'ORDER BY', 'HAVING', 'SET']);
const CLAUSE = /\b(SELECT|FROM|JOIN|WHERE|ON|GROUP\s+BY|ORDER\s+BY|HAVING|SET|UPDATE|INTO|VALUES|LIMIT|OFFSET)\b/gi;

/** A word after which the expression goes on, so the next word is not an alias */
const CONTINUES = new Set(
  'select distinct all as and or not case when then else in is like between'.split(' ')
);
const EXPRESSION_END = /([A-Za-z_][\w$]*|[)`"'\]0-9])\s+$/;
const AFTER_TABLE_NAME = new RegExp(`\\b(?:FROM|JOIN|UPDATE|INTO)\\s+${NAME}(?:\\.${NAME})*\\s+$`, 'i');

export function getSqlAutocompleteContext(
  statement: string,
  cursor: number,
  dialect: DatabaseDialect = 'mysql'
): SqlAutocompleteContext {
  const safeIdx = Math.max(0, Math.min(cursor, statement.length));
  // a name is not longer than this
  const before = statement.slice(Math.max(0, safeIdx - 200), safeIdx);

  const match = before.match(/(?:([A-Za-z0-9_$`"]+)\.)?([A-Za-z0-9_$]*)$/);
  const rawPrefix = match?.[1];
  const token = match?.[2] ?? '';
  const tokenStart = safeIdx - token.length;
  const tablePrefix = rawPrefix ? unquote(rawPrefix) : undefined;

  const masked = maskSql(statement, toSplitDialect(dialect));
  const head = masked.slice(0, rawPrefix ? tokenStart - rawPrefix.length - 1 : tokenStart);

  let clauseContext: SqlAutocompleteContext['clauseContext'] = 'general';
  // Check if the immediately preceding non-whitespace word is a table-introducing keyword
  const prevWord = /\b([A-Za-z_]+)\s+$/.exec(head.slice(-200))?.[1];
  if (prevWord?.toUpperCase() === 'AS' || (!rawPrefix && AFTER_TABLE_NAME.test(statement.slice(0, tokenStart)))) {
    clauseContext = 'alias';
  } else if (prevWord && TABLE_CLAUSE_KEYWORDS.has(prevWord.toUpperCase())) {
    clauseContext = 'table';
  } else if (!head.trim()) {
    clauseContext = 'start';
  } else {
    let last = '';
    for (const found of head.matchAll(CLAUSE)) last = found[1].toUpperCase().replace(/\s+/g, ' ');
    if (COLUMN_CLAUSES.has(last)) clauseContext = 'column';
    // SELECT id total: a column alias without AS
    const end = EXPRESSION_END.exec(head)?.[1];
    if (last === 'SELECT' && !rawPrefix && end && !CONTINUES.has(end.toLowerCase())) clauseContext = 'alias';
  }

  return { token, tokenStart, tablePrefix, clauseContext, refs: tableRefs(statement, masked) };
}

/** The names whose columns this context can use */
export function referencedTables(context: SqlAutocompleteContext): string[] {
  const { tablePrefix, refs, clauseContext } = context;
  if (tablePrefix) {
    const wanted = tablePrefix.toLowerCase();
    const ref = refs.find((r) => r.alias?.toLowerCase() === wanted);
    return [ref ? ref.name : tablePrefix];
  }
  return clauseContext === 'column' ? refs.map((r) => r.name) : [];
}

const COLUMN_LIMIT = 50;
const OTHER_LIMIT = 12;

/** Prefix matches, then substring matches, in the order given; columns have their own, larger limit */
function rankAndFilter(candidates: SqlSuggestionItem[], token: string): SqlSuggestionItem[] {
  const q = token.trim().toLowerCase();
  let ranked = candidates;
  if (q) {
    const prefixMatches: SqlSuggestionItem[] = [];
    const substringMatches: SqlSuggestionItem[] = [];
    for (const item of candidates) {
      const lbl = item.label.toLowerCase();
      if (lbl.startsWith(q)) {
        prefixMatches.push(item);
      } else if (lbl.includes(q)) {
        substringMatches.push(item);
      }
    }
    ranked = [...prefixMatches, ...substringMatches];
  }
  let columns = 0;
  let others = 0;
  return ranked.filter((item) =>
    item.kind === 'column' ? ++columns <= COLUMN_LIMIT : ++others <= OTHER_LIMIT
  );
}

export function buildSqlSuggestions(
  context: SqlAutocompleteContext,
  catalog: SqlCatalog,
  dialect: DatabaseDialect,
  forceOpen = false
): SqlSuggestionItem[] {
  const { token, tablePrefix, clauseContext, refs } = context;

  if (!forceOpen && !tablePrefix && clauseContext !== 'table' && token.length === 0) {
    return [];
  }

  const loaded = Object.keys(catalog.columnsByTable);
  const columnsOf = (table: string, detail: (key: string) => string): SqlSuggestionItem[] => {
    const key = findTableName(table, loaded);
    if (!key) return [];
    return catalog.columnsByTable[key].map((col) => ({
      label: col,
      insertText: col,
      kind: 'column',
      detail: detail(key),
    }));
  };

  if (tablePrefix) {
    const [name] = referencedTables(context);
    return rankAndFilter(columnsOf(name, (key) => `Column on ${key}`), token);
  }

  const tableItems: SqlSuggestionItem[] = catalog.tables.map((t) => ({
    label: t,
    insertText: t,
    kind: 'table',
    detail: 'Table',
  }));
  const viewItems: SqlSuggestionItem[] = catalog.views.map((v) => ({
    label: v,
    insertText: v,
    kind: 'view',
    detail: 'View',
  }));

  // a MongoDB tab runs commands, not SQL
  if (dialect === 'mongodb') return rankAndFilter([...tableItems, ...viewItems], token);

  const functions = sqlFunctions(dialect);
  const keywords = [...STATEMENT_KEYWORDS, ...CLAUSE_KEYWORDS];

  // a made-up name is not to be replaced by a suggestion, so only a keyword that it begins, such as WHERE
  if (clauseContext === 'alias') {
    if (token.length < 2 && !forceOpen) return [];
    const q = token.toLowerCase();
    return rankAndFilter(CLAUSE_KEYWORDS.filter((k) => k.label.toLowerCase().startsWith(q)), token);
  }

  if (clauseContext === 'table') {
    const tableFirst = [...tableItems, ...viewItems];
    return rankAndFilter(token ? [...tableFirst, ...keywords, ...functions] : tableFirst, token);
  }

  if (clauseContext === 'start') {
    return rankAndFilter(
      [...STATEMENT_KEYWORDS, ...STATEMENT_SNIPPETS, ...CLAUSE_KEYWORDS, ...tableItems, ...viewItems, ...functions],
      token
    );
  }

  const inStatement = new Set<string>();
  for (const ref of refs) {
    const key = findTableName(ref.name, loaded);
    if (key) inStatement.add(key);
  }
  const column = (tables: string[]) => tables.flatMap((t) => columnsOf(t, (key) => `Column (${key})`));
  const others = column(loaded.filter((t) => !inStatement.has(t)));

  if (clauseContext === 'column') {
    return rankAndFilter(
      [
        ...column([...inStatement]),
        // with no table named yet, any column may be meant
        ...(inStatement.size ? [] : others),
        ...tableItems,
        ...viewItems,
        ...functions,
        CASE_SNIPPET,
        ...keywords,
        ...(inStatement.size ? others : []),
      ],
      token
    );
  }

  return rankAndFilter([...tableItems, ...viewItems, ...column(loaded), ...functions, ...keywords], token);
}
