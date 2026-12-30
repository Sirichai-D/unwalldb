import { quoteIdentifier, quoteTableName, formatSqlValue } from '../export/result-exporter';
import type { ActiveSession } from '../connection/connection-manager';

export const pgName = (name: string) => quoteIdentifier(name, 'postgres');
/** A PostgreSQL table as the list names it ('t' or 'schema.t'), with its schema spelled out */
export const pgTable = (name: string) => (name.includes('.') ? quoteTableName(name, 'postgres') : `"public".${pgName(name)}`);
export const pgText = (value: unknown) => formatSqlValue(String(value), 'postgres');

/**
 * A table's structure from the catalog, which states defaults, constraints and indexes exactly. The
 * session needs an empty search_path (`SET search_path TO pg_catalog`), so every name comes with its
 * schema. Not covered: domains, extensions, functions (trigger functions too), views, grants and
 * partitioning.
 */
export async function readPostgresStructure(session: ActiveSession, name: string) {
  const table = pgTable(name);
  const oid = `to_regclass(${pgText(table)})`;
  const rowsOf = async (sql: string) => (await session.adapter.query<any>(sql)).rows;

  const columns = await rowsOf(`
    SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null,
      a.attidentity AS identity, a.attgenerated AS generated, pg_get_expr(d.adbin, d.adrelid) AS def,
      col_description(a.attrelid, a.attnum) AS comment,
      (SELECT format('%I.%I', n.nspname, c.collname) FROM pg_collation c JOIN pg_namespace n ON n.oid = c.collnamespace
        WHERE c.oid = a.attcollation AND a.attcollation <> t.typcollation) AS collation
    FROM pg_attribute a
    JOIN pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = ${oid} AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum`);

  const enums = await rowsOf(`
    SELECT DISTINCT n.nspname AS schema, format('%I.%I', n.nspname, e.typname) AS name,
      (SELECT string_agg(quote_literal(enumlabel), ', ' ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid = e.oid) AS labels
    FROM pg_attribute a
    JOIN pg_type t ON t.oid = a.atttypid
    JOIN pg_type e ON e.oid = CASE WHEN t.typelem <> 0 THEN t.typelem ELSE t.oid END
    JOIN pg_namespace n ON n.oid = e.typnamespace
    WHERE a.attrelid = ${oid} AND a.attnum > 0 AND NOT a.attisdropped AND e.typtype = 'e'`);

  // used by a default (serial) or behind an identity column
  const sequences = await rowsOf(`
    SELECT DISTINCT n.nspname AS schema, format('%I.%I', n.nspname, s.relname) AS name, dep.deptype = 'i' AS identity,
      format_type(q.seqtypid, NULL) AS type, q.seqstart AS start, q.seqincrement AS increment,
      q.seqmin AS min, q.seqmax AS max, q.seqcache AS cache, q.seqcycle AS cycle,
      (SELECT a.attname FROM pg_depend o JOIN pg_attribute a ON a.attrelid = o.refobjid AND a.attnum = o.refobjsubid
        WHERE o.classid = 'pg_class'::regclass AND o.objid = s.oid AND o.refobjid = ${oid}
          AND o.deptype IN ('a', 'i')) AS column
    FROM pg_class s
    JOIN pg_namespace n ON n.oid = s.relnamespace
    JOIN pg_sequence q ON q.seqrelid = s.oid
    JOIN pg_depend dep ON
      (dep.classid = 'pg_class'::regclass AND dep.objid = s.oid AND dep.refobjid = ${oid} AND dep.deptype = 'i')
      OR (dep.refclassid = 'pg_class'::regclass AND dep.refobjid = s.oid AND dep.classid = 'pg_attrdef'::regclass
        AND dep.objid IN (SELECT oid FROM pg_attrdef WHERE adrelid = ${oid}))
    WHERE s.relkind = 'S'`);

  const constraints = await rowsOf(`
    SELECT conname AS name, contype AS type, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE conrelid = ${oid} AND contype IN ('p', 'u', 'c', 'x', 'f')
    ORDER BY contype <> 'p', conname`);
  // those that are not there for a constraint
  const indexes = await rowsOf(`
    SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
    WHERE i.indrelid = ${oid} AND NOT EXISTS
      (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid AND c.conrelid = i.indrelid)
    ORDER BY 1`);
  const triggers = await rowsOf(`
    SELECT tgname AS name, pg_get_triggerdef(oid) AS def, tgenabled AS enabled
    FROM pg_trigger WHERE tgrelid = ${oid} AND NOT tgisinternal ORDER BY tgname`);
  const [info] = await rowsOf(`SELECT obj_description(${oid}, 'pg_class') AS comment`);

  const sequenceOptions = (q: any) => `START WITH ${q.start} INCREMENT BY ${q.increment}`;
  const lines = columns.map((c) => {
    const parts = [pgName(c.name), c.type];
    if (c.collation) parts.push(`COLLATE ${c.collation}`);
    if (c.generated) parts.push(`GENERATED ALWAYS AS (${c.def}) ${c.generated === 'v' ? 'VIRTUAL' : 'STORED'}`);
    else if (c.identity) {
      const q = sequences.find((x) => x.identity && x.column === c.name);
      parts.push(`GENERATED ${c.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY${q ? ` (${sequenceOptions(q)})` : ''}`);
    } else if (c.def !== null && c.def !== undefined) parts.push(`DEFAULT ${c.def}`);
    if (c.not_null) parts.push('NOT NULL');
    return parts.join(' ');
  });
  const constraint = (c: any) => `CONSTRAINT ${pgName(c.name)} ${c.def}`;
  lines.push(...constraints.filter((c) => c.type !== 'f').map(constraint));

  const schemas = new Set<string>(
    [name.includes('.') ? name.slice(0, name.indexOf('.')) : 'public', ...enums.map((e) => e.schema), ...sequences.map((q) => q.schema)]
  );
  schemas.delete('public');
  const before = [...schemas].map((schema) => `CREATE SCHEMA IF NOT EXISTS ${pgName(schema)}`);
  for (const e of enums) {
    before.push(
      `DO $unwalldb$ BEGIN CREATE TYPE ${e.name} AS ENUM (${e.labels}); EXCEPTION WHEN duplicate_object THEN NULL; END $unwalldb$`
    );
  }

  const owned: string[] = [];
  for (const q of sequences) {
    if (q.identity) continue;
    before.push(
      `CREATE SEQUENCE IF NOT EXISTS ${q.name} AS ${q.type} ${sequenceOptions(q)} MINVALUE ${q.min} MAXVALUE ${q.max} CACHE ${q.cache}${q.cycle ? ' CYCLE' : ''}`
    );
    if (q.column) owned.push(`ALTER SEQUENCE ${q.name} OWNED BY ${table}.${pgName(q.column)}`);
  }
  const after = [...owned, ...indexes.map((i) => String(i.def))];
  if (info?.comment) after.push(`COMMENT ON TABLE ${table} IS ${pgText(info.comment)}`);
  for (const c of columns) {
    if (c.comment) after.push(`COMMENT ON COLUMN ${table}.${pgName(c.name)} IS ${pgText(c.comment)}`);
  }

  /** Where each sequence is now, for once the rows are in */
  const sequenceValues = async () => {
    const statements: string[] = [];
    for (const q of sequences) {
      const [state] = await rowsOf(`SELECT last_value::text AS value, is_called FROM ${q.name}`);
      // an identity column's sequence is new, under whatever name the server gave it
      const target = q.identity ? `pg_get_serial_sequence(${pgText(table)}, ${pgText(q.column)})` : pgText(q.name);
      statements.push(`SELECT setval(${target}, ${state.value}, ${state.is_called ? 'true' : 'false'})`);
    }
    return statements;
  };

  return {
    ddl: `CREATE TABLE ${table} (${lines.join(', ')})`,
    before,
    after,
    sequenceValues,
    foreignKeys: constraints.filter((c) => c.type === 'f').map((c) => `ALTER TABLE ${table} ADD ${constraint(c)}`),
    identity: columns.some((c) => c.identity === 'a'),
    /** Those a value can be written to */
    columns: columns.filter((c) => !c.generated).map((c) => String(c.name)),
    triggers: triggers.map((t) => {
      const state = ({ D: 'DISABLE', R: 'ENABLE REPLICA', A: 'ENABLE ALWAYS' } as Record<string, string>)[t.enabled];
      const sql = [String(t.def)];
      if (state) sql.push(`ALTER TABLE ${table} ${state} TRIGGER ${pgName(t.name)}`);
      return { name: String(t.name), sql };
    }),
  };
}
