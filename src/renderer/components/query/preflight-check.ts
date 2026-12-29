/**
 * Local pre-flight check (D5/D6): finds risky statements before they run and writes a backup script.
 * Offline and synchronous: no query, no network.
 */

import { maskSql, splitSqlStatementSpans, toSplitDialect } from '../../../shared/sql/statement-splitter';
import { quoteIdentifier } from '../../../shared/sql/object-name';
import type { DatabaseDialect } from '../../../shared/types/connection';
import { analyzeDangerousSql } from './safety-guardrail';

export type PreflightEnvironment = 'dev' | 'staging' | 'prod';
export type PreflightRisk = 'high' | 'medium' | 'low';
export type PreflightKind =
  | 'drop-table'
  | 'drop-other'
  | 'truncate'
  | 'delete'
  | 'update'
  | 'alter-table'
  /** Flagged by the old prod guard but no verb above (a routine body, MongoDB shell) */
  | 'other';

export const LARGE_TABLE_ROW_THRESHOLD = 50_000;

export interface PreflightFinding {
  /** The statement's text as written */
  statement: string;
  kind: PreflightKind;
  /** Target tables as written, unquoted (`gis.parcels`); empty when unknown */
  tables: string[];
  /** A top-level WHERE (UPDATE/DELETE only) */
  hasWhere: boolean;
  /** Largest known estimate among `tables`; undefined when unknown */
  estimatedRows?: number;
  risk: PreflightRisk;
  /** This statement alone opens the pre-flight window before Run */
  prompts: boolean;
  /** English, one sentence each */
  warnings: string[];
  /** Undefined when no backup can be written; `warnings` says why */
  backupSql?: string;
}

export interface PreflightResult {
  findings: PreflightFinding[];
  /** Highest risk among findings; null when there are none */
  riskLevel: PreflightRisk | null;
  /** Any finding prompts */
  shouldPrompt: boolean;
  /** Every backupSql, in statement order; '' when none */
  backupSql: string;
  /** Dialect lock advice, set when a target has at least LARGE_TABLE_ROW_THRESHOLD rows */
  lockAdvice?: string;
}

export interface PreflightOptions {
  dialect: DatabaseDialect;
  environment: PreflightEnvironment;
  /** The tab's database: estimates apply only to unqualified names or names qualified with it */
  database?: string;
  /** From listObjects, keyed by its object name; never from COUNT(*) */
  rowEstimates: Record<string, number | undefined>;
  /** For the backup name; tests pass a fixed date */
  now?: Date;
}

/** A word, a quoted name, a string or one punctuation character; comments are left out */
interface Token {
  type: 'word' | 'name' | 'string' | 'punct';
  /** Without its quotes */
  value: string;
  /** `value` upper-cased for a word, '' otherwise */
  upper: string;
  start: number;
  end: number;
  /** Paren depth; a paren itself has the depth outside it */
  depth: number;
}

const WORD_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;
const EXECUTABLE_MARKER = /\/\*M?!\d*/y;

/** `mask` (maskSql of `text`) tells code from comments and quotes; only the latter are read here */
function tokenize(text: string, mask: string, dialect: DatabaseDialect): Token[] {
  const mysql = toSplitDialect(dialect) === 'mysql';
  const pg = dialect === 'postgres';
  const tokens: Token[] = [];
  let depth = 0;
  let i = 0;
  const add = (type: Token['type'], value: string, end: number) => {
    if (value === ')') depth--;
    tokens.push({ type, value, upper: type === 'word' ? value.toUpperCase() : '', start: i, end, depth });
    if (value === '(') depth++;
    i = end;
  };
  const skipTo = (found: number, length: number) => (i = found < 0 ? text.length : found + length);

  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
    } else if (mask[i] === c && c !== ' ') {
      let end = i + 1;
      if (WORD_CHAR.test(c)) while (end < text.length && mask[end] === text[end] && WORD_CHAR.test(text[end])) end++;
      add(WORD_CHAR.test(c) ? 'word' : 'punct', text.slice(i, end), end);
    } else if (text.startsWith('/*', i)) {
      EXECUTABLE_MARKER.lastIndex = i;
      const marker = mysql ? EXECUTABLE_MARKER.exec(text)?.[0] : undefined;
      if (marker) {
        i += marker.length;
        continue;
      }
      // PostgreSQL comments nest
      let open = 1;
      for (i += 2; i < text.length && open > 0; i++) {
        if (text.startsWith('*/', i)) {
          open--;
          i++;
        } else if (pg && text.startsWith('/*', i)) {
          open++;
          i++;
        }
      }
    } else if (text.startsWith('*/', i)) {
      i += 2;
    } else if (text.startsWith('--', i) || (mysql && c === '#')) {
      skipTo(text.indexOf('\n', i), 1);
    } else if (c === "'" || c === '"' || c === '`' || (c === '[' && dialect === 'sqlite')) {
      const close = c === '[' ? ']' : c;
      const backslash = (mysql && c !== '`') || (pg && c === "'" && /e/i.test(text[i - 1] ?? ''));
      let value = '';
      let end = i + 1;
      for (; end < text.length; end++) {
        if (backslash && text[end] === '\\') value += text[++end] ?? '';
        else if (text[end] !== close) value += text[end];
        else if (close !== ']' && text[end + 1] === close) value += text[end++];
        else break;
      }
      add(c === "'" ? 'string' : 'name', value, Math.min(end + 1, text.length));
    } else {
      DOLLAR_TAG.lastIndex = i;
      const tag = pg ? DOLLAR_TAG.exec(text)?.[0] : undefined;
      if (tag) {
        const found = text.indexOf(tag, i + tag.length);
        add('string', '', found < 0 ? text.length : found + tag.length);
      } else {
        i++;
      }
    }
  }
  return tokens;
}

interface Name {
  parts: { value: string; quoted: boolean }[];
  start: number;
  end: number;
  /** Index of the token after the name */
  next: number;
}

const isNamePart = (token?: Token) => token?.type === 'word' || token?.type === 'name';
const isPunct = (token: Token | undefined, value: string) => token?.type === 'punct' && token.value === value;

function readName(tokens: Token[], at: number): Name | undefined {
  if (!isNamePart(tokens[at])) return undefined;
  const parts: Name['parts'] = [];
  let next = at;
  for (;;) {
    parts.push({ value: tokens[next].value, quoted: tokens[next].type === 'name' });
    next++;
    if (!isPunct(tokens[next], '.') || !isNamePart(tokens[next + 1])) break;
    next++;
  }
  return { parts, start: tokens[at].start, end: tokens[next - 1].end, next };
}

const written = (name: Name) => name.parts.map((part) => part.value).join('.');

/** Index after any of `words` */
function skipWords(tokens: Token[], at: number, words: string[]): number {
  while (words.includes(tokens[at]?.upper)) at++;
  return at;
}

/** A comma list of names, as after DROP TABLE and TRUNCATE */
function readNameList(tokens: Token[], at: number): Name[] {
  const names: Name[] = [];
  for (;;) {
    const name = readName(tokens, skipWords(tokens, at, ['ONLY']));
    if (!name) return names;
    names.push(name);
    at = name.next;
    // `t.*` or `t *`
    if (isPunct(tokens[at], '.') && isPunct(tokens[at + 1], '*')) at += 2;
    else if (isPunct(tokens[at], '*')) at++;
    if (!isPunct(tokens[at], ',')) return names;
    at++;
  }
}

/** Words that can follow a table name and are not its alias */
const NOT_ALIAS = new Set(
  'SET WHERE ORDER LIMIT RETURNING USING PARTITION INDEXED NOT JOIN INNER LEFT RIGHT FULL CROSS NATURAL STRAIGHT_JOIN ON USE FORCE IGNORE'.split(' ')
);

/** `name [[AS] alias]` */
function readRef(tokens: Token[], at: number) {
  const name = readName(tokens, at);
  if (!name) return undefined;
  let next = isPunct(tokens[name.next], '*') ? name.next + 1 : name.next;
  if (tokens[next]?.upper === 'AS') next++;
  const token = tokens[next];
  const alias = isNamePart(token) && !NOT_ALIAS.has(token!.upper) ? token : undefined;
  return { name, alias, next: alias ? next + 1 : next };
}

type Ref = NonNullable<ReturnType<typeof readRef>>;

/** The refs of a FROM / USING list, up to its WHERE */
function readRefs(tokens: Token[], at: number): Ref[] {
  const refs: Ref[] = [];
  const depth = tokens[at]?.depth;
  for (let i = at; i < tokens.length; i++) {
    if (tokens[i].depth !== depth) continue;
    if (tokens[i].upper === 'WHERE') break;
    if (i !== at && !isPunct(tokens[i - 1], ',') && !['JOIN', 'STRAIGHT_JOIN'].includes(tokens[i - 1].upper)) continue;
    const ref = readRef(tokens, i);
    if (ref) refs.push(ref);
  }
  return refs;
}

/** The table a MySQL multi-table DELETE target means: an alias, or a table named in the list */
function resolveTarget(target: Name, refs: Ref[]): Name | undefined {
  const wanted = written(target).toLowerCase();
  const byAlias = refs.find((ref) => ref.alias?.value.toLowerCase() === wanted);
  if (byAlias) return byAlias.name;
  return refs.find((ref) => {
    if (ref.alias) return false;
    const name = written(ref.name).toLowerCase();
    return name === wanted || name.endsWith(`.${wanted}`);
  })?.name;
}

interface Dml {
  kind: 'delete' | 'update';
  /** Undefined when it is not clear which table changes */
  target?: Name;
  /** `UPDATE t [AS a]` / `DELETE FROM t [AS a]` and nothing else that picks rows */
  simple: boolean;
  alias?: Token;
  where?: { start: number; end: number };
}

/** `tokens[at]` is DELETE or UPDATE; `limiting` blanks what may not limit the statement */
function readDml(text: string, limiting: string, tokens: Token[], at: number, dialect: DatabaseDialect): Dml {
  const depth = tokens[at].depth;
  const outside = tokens.findIndex((token, i) => i > at && token.depth < depth);
  const scope = tokens.slice(0, outside < 0 ? tokens.length : outside);
  const mysql = toSplitDialect(dialect) === 'mysql';
  const top = (from: number, test: (token: Token, i: number) => boolean) => {
    for (let i = from; i < scope.length; i++) if (scope[i].depth === depth && test(scope[i], i)) return i;
    return -1;
  };

  const kind = tokens[at].upper === 'DELETE' ? 'delete' : 'update';
  const dml: Dml = { kind, simple: false };
  let i = skipWords(scope, at + 1, ['LOW_PRIORITY', 'QUICK', 'IGNORE']);
  let whereFrom = i;

  if (kind === 'update') {
    if (scope[i]?.upper === 'OR') i += 2;
    const ref = readRef(scope, skipWords(scope, i, ['ONLY']));
    const set = top(i, (token) => token.upper === 'SET');
    if (ref && set >= 0) {
      const several = mysql && top(i, (t, j) => j < set && (isPunct(t, ',') || t.upper === 'JOIN' || t.upper === 'STRAIGHT_JOIN')) >= 0;
      // IS [NOT] DISTINCT FROM is a comparison, not a second table
      const from = top(set, (t, j) => t.upper === 'FROM' && scope[j - 1]?.upper !== 'DISTINCT');
      if (!several) dml.target = ref.name;
      dml.simple = ref.next === set && from < 0;
      dml.alias = ref.alias;
      whereFrom = set;
    }
  } else if (scope[i]?.upper === 'FROM') {
    const ref = readRef(scope, skipWords(scope, i + 1, ['ONLY']));
    if (ref) {
      const after = scope[ref.next];
      const using = top(ref.next, (token) => token.upper === 'USING');
      dml.simple = !after || after.depth < depth || ['WHERE', 'ORDER', 'LIMIT', 'RETURNING'].includes(after.upper);
      dml.alias = ref.alias;
      if (using >= 0 && mysql) {
        // DELETE FROM a, b USING refs: the names before USING are targets, maybe aliases
        if (readNameList(scope, i + 1).length === 1) dml.target = resolveTarget(ref.name, readRefs(scope, using + 1));
      } else if (dml.simple || using >= 0 || after?.upper === 'PARTITION' || after?.upper === 'INDEXED' || after?.upper === 'NOT') {
        dml.target = ref.name;
      }
    }
  } else {
    const targets = readNameList(scope, i);
    const from = top(i, (token) => token.upper === 'FROM');
    if (targets.length === 1 && from >= 0) dml.target = resolveTarget(targets[0], readRefs(scope, from + 1));
    whereFrom = from < 0 ? i : from;
  }

  const where = top(whereFrom, (token) => token.upper === 'WHERE' && limiting[token.start] !== ' ');
  if (where >= 0) {
    const stop = top(where + 1, (token, j) => {
      if (isPunct(scope[j - 1], '.') || isPunct(scope[j - 1], '@')) return false;
      return token.upper === 'LIMIT' || token.upper === 'RETURNING' || (token.upper === 'ORDER' && scope[j + 1]?.upper === 'BY');
    });
    dml.where = {
      start: scope[where].end,
      end: stop >= 0 ? scope[stop].start : outside < 0 ? text.length : tokens[outside].start,
    };
    if (scope[where + 1]?.upper === 'CURRENT' && scope[where + 2]?.upper === 'OF') dml.simple = false;
  }
  return dml;
}

/** A statement, or a part of one (a CTE body), that deserves a finding */
type Action =
  | { kind: 'drop-table' | 'truncate' | 'alter-table'; names: Name[] }
  | { kind: 'drop-other'; object: string }
  | (Dml & { cte: boolean });

/** Index of the statement EXPLAIN ANALYZE runs; past the end when EXPLAIN only shows a plan */
function skipExplain(tokens: Token[]): number {
  if (!['EXPLAIN', 'DESCRIBE', 'DESC'].includes(tokens[0]?.upper)) return 0;
  let analyze = false;
  let i = 1;
  for (; i < tokens.length; i++) {
    const { upper, depth } = tokens[i];
    if (upper === 'ANALYZE') analyze = true;
    else if (depth === 0 && !isPunct(tokens[i], '(') && !isPunct(tokens[i], ')') && !isPunct(tokens[i], '=') && !['VERBOSE', 'FORMAT', 'JSON', 'TREE', 'TEXT'].includes(upper)) break;
  }
  return analyze ? i : tokens.length;
}

function readActions(text: string, limiting: string, tokens: Token[], dialect: DatabaseDialect): Action[] {
  const actions: Action[] = [];
  const dml = (at: number, cte: boolean) => actions.push({ ...readDml(text, limiting, tokens, at, dialect), cte });
  let at = skipExplain(tokens);
  const verb = tokens[at]?.upper;
  let next = at + 1;

  if (verb === 'WITH') {
    for (let i = next; i + 1 < tokens.length; i++) {
      const body = tokens[i + 1].upper;
      if (isPunct(tokens[i], '(') && ['AS', 'MATERIALIZED'].includes(tokens[i - 1].upper) && (body === 'DELETE' || body === 'UPDATE')) {
        dml(i + 1, true);
      }
    }
    at = tokens.findIndex((t, i) => i > at && t.depth === 0 && ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'MERGE'].includes(t.upper));
    if (tokens[at]?.upper === 'DELETE' || tokens[at]?.upper === 'UPDATE') dml(at, true);
  } else if (verb === 'DELETE' || verb === 'UPDATE') {
    dml(at, false);
  } else if (verb === 'DROP') {
    next = skipWords(tokens, next, ['TEMPORARY', 'TEMP']);
    if (tokens[next]?.upper === 'TABLE') {
      actions.push({ kind: 'drop-table', names: readNameList(tokens, skipWords(tokens, next + 1, ['IF', 'EXISTS'])) });
    } else {
      actions.push({ kind: 'drop-other', object: tokens[next]?.upper ?? '' });
    }
  } else if (verb === 'TRUNCATE') {
    actions.push({ kind: 'truncate', names: readNameList(tokens, skipWords(tokens, next, ['TABLE'])) });
  } else if (verb === 'ALTER') {
    next = skipWords(tokens, next, ['ONLINE', 'OFFLINE', 'IGNORE']);
    if (tokens[next]?.upper === 'TABLE') {
      const name = readName(tokens, skipWords(tokens, next + 1, ['IF', 'EXISTS', 'ONLY']));
      actions.push({ kind: 'alter-table', names: name ? [name] : [] });
    }
  }
  return actions;
}

/** PostgreSQL folds unquoted names to lower case */
const folded = (name: Name, dialect: DatabaseDialect) =>
  name.parts.map((part) => (dialect === 'postgres' && !part.quoted ? part.value.toLowerCase() : part.value));

function estimate(name: Name, opts: PreflightOptions): number | undefined {
  const parts = folded(name, opts.dialect);
  let key: string | undefined;
  if (parts.length === 1) {
    // a quoted name with a dot would read as schema.table among the PostgreSQL keys
    if (opts.dialect !== 'postgres' || !parts[0].includes('.')) key = parts[0];
  } else if (parts.length === 2) {
    if (opts.dialect === 'mysql' && parts[0] === opts.database) key = parts[1];
    else if (opts.dialect === 'postgres') key = parts[0] === 'public' ? parts[1] : parts.join('.');
  }
  if (key === undefined) return undefined;
  if (Object.prototype.hasOwnProperty.call(opts.rowEstimates, key)) return opts.rowEstimates[key];
  const wanted = key.toLowerCase();
  return largest(Object.keys(opts.rowEstimates).filter((k) => k.toLowerCase() === wanted).map((k) => opts.rowEstimates[k]));
}

function largest(values: (number | undefined)[]): number | undefined {
  const known = values.filter((value): value is number => value !== undefined);
  return known.length ? Math.max(...known) : undefined;
}

const MAX_NAME = 63;

/** Quoted `<table>_bak_<time>`, in the source's schema and not yet used by this script */
function backupName(name: Name, dialect: DatabaseDialect, stamp: string, used: Set<string>): string {
  const parts = folded(name, dialect);
  const table = [...parts.pop()!];
  // PostgreSQL limits bytes, the others characters
  const length = (value: string) => (dialect === 'postgres' ? new TextEncoder().encode(value).length : [...value].length);
  for (let n = 1; ; n++) {
    const suffix = `_bak_${stamp}${n > 1 ? `_${n}` : ''}`;
    while (table.length && length(table.join('') + suffix) > MAX_NAME) table.pop();
    const backup = table.join('') + suffix;
    // by table name alone: `t` and `public.t` are usually the same place
    if (!used.has(backup.toLowerCase())) {
      used.add(backup.toLowerCase());
      return [...parts, backup].map((part) => quoteIdentifier(part, dialect)).join('.');
    }
  }
}

function timestamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}_${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

const LOCK_ADVICE: Record<ReturnType<typeof toSplitDialect>, string> = {
  mysql: 'For ALTER TABLE, use ALGORITHM=INPLACE, LOCK=NONE where supported, or take a dump first.',
  postgres: "Run SET lock_timeout = '5s'; first: ALTER TABLE, DROP and TRUNCATE take an ACCESS EXCLUSIVE LOCK.",
  sqlite: 'SQLite locks the whole database while writing; copy the .db file first.',
};

const FULL_COPY = 'The backup is a full copy of the table: the statement is too complex to filter.';

const rank: Record<PreflightRisk, number> = { low: 0, medium: 1, high: 2 };

export function analyzePreflight(sql: string, opts: PreflightOptions): PreflightResult {
  const { dialect, environment } = opts;
  const split = toSplitDialect(dialect);
  const stamp = timestamp(opts.now ?? new Date());
  const used = new Set<string>();
  const findings: PreflightFinding[] = [];
  let large = false;
  // The old prod guard stays a subset: what it flags and no verb rule reports becomes 'other'
  const guarded = new Set(environment === 'prod' ? analyzeDangerousSql(sql, dialect).matchedStatements : []);

  /** Appends the size notes and returns the backup, one CREATE per target */
  const backups = (statements: { from: Name; create: (backup: string) => string }[], warnings: string[]) => {
    const scripts = statements.map(({ from, create }) => {
      const rows = estimate(from, opts);
      const script = create(backupName(from, dialect, stamp, used));
      if (rows === undefined || rows < LARGE_TABLE_ROW_THRESHOLD) return script;
      return `-- Warning: about ${rows.toLocaleString('en-US')} rows; the copy can take long and needs disk space\n${script}`;
    });
    if (scripts.length === 0) warnings.push('No backup: the target table is not clear.');
    return scripts.length ? scripts.join('\n\n') : undefined;
  };

  const report = (statement: string, action: Action): PreflightFinding => {
    if (action.kind === 'drop-other') {
      const whole = action.object === 'DATABASE' || action.object === 'SCHEMA';
      return {
        statement, kind: 'drop-other', tables: [], hasWhere: false, risk: 'high', prompts: true,
        warnings: [
          `DROP ${action.object} removes the object for good.`,
          whole ? 'No backup is written: take a dump first.' : 'No backup is written: save its DDL first.',
        ],
      };
    }

    const isDml = action.kind === 'delete' || action.kind === 'update';
    const names = 'names' in action ? action.names : action.target ? [action.target] : [];
    const tables = names.map(written);
    const hasWhere = isDml && action.where !== undefined;
    const rows = largest(names.map((name) => estimate(name, opts)));
    const isLarge = rows !== undefined && rows >= LARGE_TABLE_ROW_THRESHOLD;
    large ||= isLarge;

    let risk: PreflightRisk = 'high';
    if (hasWhere) risk = isLarge || environment === 'prod' ? 'medium' : 'low';
    else if (action.kind === 'alter-table' && !isLarge) risk = 'medium';
    const prompts = risk === 'high' || environment !== 'dev';

    const what = tables.join(', ') || 'the target table';
    // a join, a CTE or the like: the rows touched cannot be picked out with this statement's WHERE
    const complex = (action.kind === 'delete' || action.kind === 'update') && (!action.simple || action.cte);
    const warnings = [
      {
        delete: hasWhere ? `DELETE removes the matching rows in ${what}.` : `DELETE without WHERE ${complex ? 'can remove any' : 'removes every'} row in ${what}.`,
        update: hasWhere ? `UPDATE changes the matching rows in ${what}.` : `UPDATE without WHERE ${complex ? 'can change any' : 'changes every'} row in ${what}.`,
        truncate: `TRUNCATE removes every row in ${what}.`,
        'drop-table': `DROP TABLE removes ${what} and its data.`,
        'alter-table': `ALTER TABLE changes the structure of ${what}.`,
      }[action.kind],
      rows === undefined ? 'Row count unknown.' : `About ${rows.toLocaleString('en-US')} rows (estimate).`,
    ];
    if (isLarge) warnings.push('Table Lock: the table is large, so other work on it may have to wait.');

    let backupSql: string | undefined;
    if (hasWhere && (action.kind === 'delete' || action.kind === 'update') && action.target) {
      const { target, alias, where } = action;
      // the mask of executable comments differs: what the server skips is unknown, so copy it all
      const filtered = !complex && maskSql(statement, split) === maskSql(statement, split, false);
      if (!filtered) warnings.push(FULL_COPY);
      const from = statement.slice(target.start, target.end);
      const as = alias ? ` AS ${statement.slice(alias.start, alias.end)}` : '';
      const clause = statement.slice(where!.start, where!.end).trim();
      backupSql = backups(
        [{
          from: target,
          create: (backup) =>
            filtered
              ? `CREATE TABLE ${backup} AS\nSELECT * FROM ${from}${as}\nWHERE ${clause}\n;`
              : `CREATE TABLE ${backup} AS SELECT * FROM ${from};`,
        }],
        warnings
      );
    } else {
      if (complex && names.length) warnings.push(FULL_COPY);
      backupSql = backups(
        names.map((from) => ({
          from,
          create: (backup: string) => `CREATE TABLE ${backup} AS SELECT * FROM ${statement.slice(from.start, from.end)};`,
        })),
        warnings
      );
      if (action.kind === 'drop-table' || action.kind === 'alter-table') {
        warnings.push('The copy keeps the data, not indexes, constraints or triggers.');
      }
    }

    return { statement, kind: action.kind, tables, hasWhere, estimatedRows: rows, risk, prompts, warnings, backupSql };
  };

  for (const { text } of splitSqlStatementSpans(sql, split)) {
    const mask = maskSql(text, split);
    if (!mask.trim()) continue;
    const actions =
      dialect === 'mongodb' ? [] : readActions(text, maskSql(text, split, false), tokenize(text, mask, dialect), dialect);
    findings.push(...actions.map((action) => report(text, action)));
    if (actions.length === 0 && guarded.has(text)) {
      const { reasons } = analyzeDangerousSql(text, dialect);
      findings.push({
        statement: text, kind: 'other', tables: [], hasWhere: false, risk: 'high', prompts: true,
        warnings: reasons.length ? reasons : ['Dangerous statement detected.'],
      });
    }
  }

  return {
    findings,
    riskLevel: findings.reduce<PreflightRisk | null>((top, f) => (top && rank[top] >= rank[f.risk] ? top : f.risk), null),
    shouldPrompt: findings.some((f) => f.prompts),
    backupSql: findings.flatMap((f) => f.backupSql ?? []).join('\n\n'),
    ...(large ? { lockAdvice: LOCK_ADVICE[split] } : {}),
  };
}
