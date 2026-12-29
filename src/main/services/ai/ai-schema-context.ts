// The table structure that goes into an AI prompt. Every field is picked by name: comments, defaults,
// enum values, partial index predicates and connection details never get in.
import type { AiProviderKind, AiSchemaPolicy } from '../../../shared/types/ai';
import type { TableColumnDefinition, TableSchema } from '../../../shared/types/designer';
import type { DatabaseObjectSummary } from '../../../shared/types/table';
import { findTableName, tablesInSql } from '../../../shared/sql/table-refs';
import type { TableManager } from '../table/table-manager';

export type AiDialect = 'mysql' | 'postgres' | 'sqlite';
export type AiEnvironment = 'dev' | 'staging' | 'prod';

export interface SchemaContextInput {
  tableManager: Pick<TableManager, 'listObjects' | 'getTableSchema'>;
  sessionId: string;
  database: string;
  dialect: AiDialect;
  providerKind: AiProviderKind;
  environment: AiEnvironment;
  policy: AiSchemaPolicy;
  selectedTables: string[];
  currentSql?: string;
}

export interface SchemaContext {
  effectivePolicy: AiSchemaPolicy;
  /** The tables whose structure is in `text` */
  attachedTables: string[];
  text: string;
  postgis: boolean;
}

const MAX_TABLES = 10;
const MAX_NAMES = 200;
const MAX_CHARS = 12_000;
const MAX_TYPE = 60;
const QUOTED = /'(?:[^'\\]|\\.|'')*'/g;

export function sizeLabel(rows: number): string {
  if (rows < 10_000) return 'small (<10k)';
  return rows <= 100_000 ? 'medium (10k-100k)' : 'large (>100k)';
}

export function effectivePolicy(policy: AiSchemaPolicy, kind: AiProviderKind, environment: AiEnvironment): AiSchemaPolicy {
  if (kind !== 'external') return policy;
  if (policy === 'all-names-local') return 'selected-only';
  return environment === 'prod' && policy === 'referenced-and-selected' ? 'selected-only' : policy;
}

/** An enum or set carries its values in `length` (MySQL) or in the type itself (SQLite): only their count is sent */
function typeText(column: TableColumnDefinition): string {
  const inline = /^(ENUM|SET)\s*\(([\s\S]*)\)/i.exec(column.type);
  const base = inline ? inline[1] : column.type;
  let text = base;
  if (/^(ENUM|SET)$/i.test(base)) {
    const values = inline ? inline[2] : String(column.length ?? '');
    const count = values.match(QUOTED)?.length;
    if (count) text = `${base.toUpperCase()}(${count} values)`;
  } else {
    text = text.replace(QUOTED, "'…'");
    if (typeof column.length === 'number') {
      text += `(${column.length}${typeof column.decimals === 'number' ? `,${column.decimals}` : ''})`;
    }
  }
  return text.slice(0, MAX_TYPE);
}

function rowsText(rows: number | undefined, kind: AiProviderKind): string {
  if (typeof rows !== 'number' || !Number.isFinite(rows) || rows < 0) return '';
  return kind === 'external' ? ` (${sizeLabel(rows)})` : ` (~${rows.toLocaleString('en-US')} rows)`;
}

/** `allowed` limits the tables a foreign key may name; absent, any */
function tableText(name: string, schema: TableSchema, rows: string, allowed?: Set<string>): string {
  const lines = [`table ${name}${rows}`];
  lines.push(
    `  columns: ${schema.columns
      .map((c) => `${c.name} ${typeText(c)}${c.primaryKey ? ' PK' : ''}${c.notNull ? ' NOT NULL' : ''}`)
      .join(', ')}`
  );
  for (const fk of schema.foreignKeys) {
    if (allowed && !allowed.has(fk.referencedTable.toLowerCase())) continue;
    // SQLite gives no column names for `REFERENCES t`
    const target = fk.referencedColumns.filter(Boolean).join(', ');
    lines.push(`  foreign key: (${fk.columns.join(', ')}) -> ${fk.referencedTable}${target ? `(${target})` : ''}`);
  }
  for (const index of schema.indexes) {
    const columns = index.columns.filter((c) => c.name && !c.expression).map((c) => c.name);
    if (columns.length) {
      lines.push(`  index: ${index.type === 'UNIQUE' ? 'unique ' : ''}${index.name} (${columns.join(', ')})`);
    }
  }
  return lines.join('\n');
}

/** As many names as fit, under a heading */
function nameList(names: string[]): string {
  let text = '';
  for (const name of names.slice(0, MAX_NAMES)) {
    const next = text ? `${text}, ${name}` : `All tables (names only): ${name}`;
    if (next.length > MAX_CHARS) break;
    text = next;
  }
  return text;
}

/** Selected tables first (by their exact name), then those the SQL names */
function chooseTables(input: SchemaContextInput, policy: AiSchemaPolicy, known: DatabaseObjectSummary[]) {
  const names = known.map((o) => o.name);
  const chosen = new Set<string>();
  for (const selected of input.selectedTables) {
    const match = names.includes(selected)
      ? selected
      : names.find((n) => n.toLowerCase() === selected.toLowerCase());
    if (match) chosen.add(match);
  }
  if (policy !== 'selected-only') {
    for (let ref of tablesInSql(input.currentSql ?? '', input.dialect)) {
      // on MySQL a qualifier is a database: another one's table is not the one of the same name here
      const dot = ref.indexOf('.');
      if (input.dialect === 'mysql' && dot >= 0) {
        if (ref.slice(0, dot).toLowerCase() !== input.database.toLowerCase()) continue;
        ref = ref.slice(dot + 1);
      }
      const match = findTableName(ref, names);
      if (match) chosen.add(match);
    }
  }
  return [...chosen].slice(0, MAX_TABLES);
}

export async function buildSchemaContext(input: SchemaContextInput): Promise<SchemaContext> {
  const { tableManager, sessionId, database, dialect, providerKind } = input;
  const policy = effectivePolicy(input.policy, providerKind, input.environment);
  const empty = { effectivePolicy: policy, attachedTables: [], text: '', postgis: false };
  if (policy === 'sql-only') return empty;
  const namesNothing =
    !input.selectedTables.length && (policy === 'selected-only' || !tablesInSql(input.currentSql ?? '', dialect).length);
  if (namesNothing && policy !== 'all-names-local') return empty;

  const known = (await tableManager.listObjects(sessionId, database)).filter(
    (o) => o.kind === 'table' || o.kind === 'view'
  );
  const tables: { name: string; schema: TableSchema; rows: string }[] = [];
  for (const name of chooseTables(input, policy, known)) {
    const schema = await tableManager.getTableSchema(sessionId, database, name);
    const rows = rowsText(known.find((o) => o.name === name)?.estimatedRows, providerKind);
    tables.push({ name, schema, rows });
  }

  const head = policy === 'all-names-local' ? nameList(known.map((o) => o.name)) : '';
  const fit = (candidates: typeof tables) => {
    // only an external provider is kept from learning the names of tables that are not attached
    const allowed = providerKind === 'external' ? new Set(candidates.map((t) => t.name.toLowerCase())) : undefined;
    let text = head;
    const included: typeof tables = [];
    for (const table of candidates) {
      const block = tableText(table.name, table.schema, table.rows, allowed);
      const next = text ? `${text}\n\n${block}` : block;
      if (next.length > MAX_CHARS) continue;
      text = next;
      included.push(table);
    }
    return { text, included };
  };

  let result = fit(tables);
  // again without the names of the tables that did not fit; the text only gets shorter
  if (result.included.length < tables.length) result = fit(result.included);

  return {
    effectivePolicy: policy,
    attachedTables: result.included.map((t) => t.name),
    text: result.text,
    postgis:
      dialect === 'postgres' &&
      result.included.some((t) => t.schema.columns.some((c) => /(^|\.)"?(geometry|geography)\b/i.test(c.type))),
  };
}
