import type { DatabaseDialect } from '../types/connection';
import type { TableSchema, TableColumnDefinition, TableIndexDefinition, TableForeignKeyDefinition } from '../types/designer';

/**
 * A column on its way to another dialect. Generation expressions are the source's SQL, so it goes as a
 * plain column; for PostgreSQL a default it may not be able to run stays text.
 */
export function forOtherDialect(column: TableColumnDefinition, target: DatabaseDialect): TableColumnDefinition {
  const { generated: _generated, generationExpression: _expression, generatedStored: _stored, ...plain } = column;
  const def = String(plain.defaultValue ?? '').trim();
  if (target !== 'postgres' || !def || /^'|^(NULL|NOW\(\))$|^CURRENT_TIMESTAMP(\(\d*\))?$/i.test(def)) return plain;
  return { ...plain, defaultValue: `'${def.replace(/'/g, "''")}'`, defaultIsExpression: undefined };
}

/** Primary key columns in key order; a column not yet placed in the key goes last */
export function primaryKeyColumns(columns: TableColumnDefinition[]): TableColumnDefinition[] {
  const place = (c: TableColumnDefinition) => c.primaryKeyOrder ?? Number.MAX_SAFE_INTEGER;
  return columns.filter((c) => c.primaryKey).sort((a, b) => place(a) - place(b));
}

/** What an index is apart from its name: two that differ here need it built again */
export function indexSignature(index: TableIndexDefinition): string {
  return JSON.stringify([
    index.type,
    index.method || 'BTREE',
    index.partialPredicate || '',
    index.columns.map((c) => [c.name, c.order || 'ASC', c.nulls || '', c.prefixLength || 0, Boolean(c.expression)]),
  ]);
}

export function foreignKeySignature(fk: TableForeignKeyDefinition): string {
  return JSON.stringify([
    fk.columns,
    fk.referencedTable,
    fk.referencedColumns,
    fk.onDelete || 'NO ACTION',
    fk.onUpdate || 'NO ACTION',
  ]);
}

/** `rename` applied to every column the indexes and foreign keys name; an expression is SQL and stays */
export function renameColumnRefs(schema: TableSchema, rename: (name: string) => string, selfTable = schema.tableName): TableSchema {
  return {
    ...schema,
    indexes: (schema.indexes || []).map((i) => ({
      ...i,
      columns: i.columns.map((c) => (c.expression ? c : { ...c, name: rename(c.name) })),
    })),
    foreignKeys: (schema.foreignKeys || []).map((f) => ({
      ...f,
      columns: f.columns.map(rename),
      referencedColumns: f.referencedTable === selfTable ? f.referencedColumns.map(rename) : f.referencedColumns,
    })),
  };
}

/** The original as it stands once the RENAME COLUMN statements have run: what the rest is compared with */
export function afterColumnRenames(original: TableSchema, current: TableSchema): TableSchema {
  const names = new Set(original.columns.map((c) => c.name));
  const renames = new Map(
    current.columns
      .filter((c) => c.previousName && c.previousName !== c.name && names.has(c.previousName))
      .map((c) => [c.previousName as string, c.name])
  );
  const rename = (name: string) => renames.get(name) ?? name;
  return renameColumnRefs({ ...original, columns: original.columns.map((c) => ({ ...c, name: rename(c.name) })) }, rename);
}
