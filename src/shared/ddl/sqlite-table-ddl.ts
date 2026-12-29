import type { TableSchema, TableColumnDefinition, DDLDiffResult } from '../types/designer';
import { afterColumnRenames, indexSignature, foreignKeySignature } from './definitions';

function escapeId(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function escapeString(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

export function formatSQLiteColumn(col: TableColumnDefinition, isSinglePkAutoInc = false): string {
  const parts = [escapeId(col.name)];

  if (isSinglePkAutoInc) {
    parts.push('INTEGER PRIMARY KEY AUTOINCREMENT');
    return parts.join(' ');
  }

  const typeStr = (col.type || 'TEXT').toUpperCase();
  parts.push(typeStr);

  if (col.notNull) {
    parts.push('NOT NULL');
  }

  if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
    const def = String(col.defaultValue).trim();
    if (/^CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|NULL$/i.test(def) || def.startsWith("'")) {
      parts.push(`DEFAULT ${def}`);
    } else {
      parts.push(`DEFAULT ${escapeString(def)}`);
    }
  }

  return parts.join(' ');
}

export function generateSQLiteCreate(schema: TableSchema): DDLDiffResult {
  const lines: string[] = [];
  const currentTable = escapeId(schema.tableName);

  const pkCols = schema.columns.filter((c) => c.primaryKey);
  const isSinglePkAutoInc = pkCols.length === 1 && Boolean(pkCols[0].autoIncrement);

  // 1. Column definitions
  for (const col of schema.columns) {
    const isThisColSingleAutoInc = isSinglePkAutoInc && col.primaryKey;
    lines.push(`  ${formatSQLiteColumn(col, isThisColSingleAutoInc)}`);
  }

  // 2. Primary key if not inline single autoInc
  if (!isSinglePkAutoInc && pkCols.length > 0) {
    const pkNames = pkCols.map((c) => escapeId(c.name)).join(', ');
    lines.push(`  PRIMARY KEY (${pkNames})`);
  }

  // 3. Foreign Keys (table-level in SQLite)
  for (const fk of schema.foreignKeys || []) {
    const localCols = fk.columns.map(escapeId).join(', ');
    const refCols = fk.referencedColumns.map(escapeId).join(', ');
    const onDel = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : '';
    const onUpd = fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : '';
    lines.push(
      `  FOREIGN KEY (${localCols}) REFERENCES ${escapeId(fk.referencedTable)} (${refCols})${onDel}${onUpd}`
    );
  }

  const createTableSql = `CREATE TABLE ${currentTable} (\n${lines.join(',\n')}\n);`;
  const allStatements: string[] = [createTableSql];

  // 4. Indexes (created as separate statements)
  for (const idx of schema.indexes || []) {
    if (idx.type === 'PRIMARY') continue;
    const colList = idx.columns.map((c) => `${escapeId(c.name)}${c.order ? ` ${c.order}` : ''}`).join(', ');
    const unique = idx.type === 'UNIQUE' ? 'UNIQUE ' : '';
    const partial = idx.partialPredicate ? ` WHERE ${idx.partialPredicate}` : '';
    allStatements.push(`CREATE ${unique}INDEX IF NOT EXISTS ${escapeId(idx.name)} ON ${currentTable} (${colList})${partial};`);
  }

  return {
    sql: allStatements.join('\n'),
    statements: allStatements,
    isComplexAlter: false,
  };
}

export function generateSQLiteAlter(original: TableSchema, current: TableSchema): DDLDiffResult {
  const statements: string[] = [];
  const warnings: string[] = [];
  const currentTable = escapeId(current.tableName);
  const origTable = escapeId(original.tableName);

  // 1. Rename table if changed
  if (original.tableName !== current.tableName) {
    statements.push(`ALTER TABLE ${origTable} RENAME TO ${currentTable};`);
  }

  // from here on the original goes by its new column names
  const renamedFrom = original;
  original = afterColumnRenames(original, current);
  const origColMap = new Map(original.columns.map((c) => [c.name, c]));
  const currColMap = new Map(current.columns.map((c) => [c.name, c]));
  const origIdxMap = new Map((original.indexes || []).map((i) => [i.name, i]));
  const currIdxMap = new Map((current.indexes || []).map((i) => [i.name, i]));

  // 2. Drop removed and changed indexes BEFORE dropping columns (Prevents SQLite index integrity error)
  for (const origIdx of original.indexes || []) {
    if (origIdx.type === 'PRIMARY') continue;
    const kept = currIdxMap.get(origIdx.name);
    if (!kept || indexSignature(kept) !== indexSignature(origIdx)) {
      statements.push(`DROP INDEX IF EXISTS ${escapeId(origIdx.name)};`);
    }
  }

  // 3. Renamed columns (Native Node 24 SQLite 3.25.0+)
  for (const col of current.columns) {
    if (col.previousName && col.previousName !== col.name && renamedFrom.columns.some((c) => c.name === col.previousName)) {
      statements.push(
        `ALTER TABLE ${currentTable} RENAME COLUMN ${escapeId(col.previousName)} TO ${escapeId(col.name)};`
      );
    }
  }

  // 4. Dropped columns (Native Node 24 SQLite 3.35.0+)
  for (const origCol of original.columns) {
    const isStillPresent = currColMap.has(origCol.name);
    if (!isStillPresent) {
      statements.push(`ALTER TABLE ${currentTable} DROP COLUMN ${escapeId(origCol.name)};`);
    }
  }

  // 5. Added columns (Native SQLite)
  for (const col of current.columns) {
    if (!origColMap.has(col.name)) {
      statements.push(`ALTER TABLE ${currentTable} ADD COLUMN ${formatSQLiteColumn(col)};`);
    }
  }

  // 6. Type or constraint modification check (Warning in SQLite)
  for (const col of current.columns) {
    const origCol = origColMap.get(col.name);

    if (origCol) {
      const typeChanged = (origCol.type || '').toUpperCase() !== (col.type || '').toUpperCase();
      const notNullChanged = origCol.notNull !== col.notNull;
      const defaultChanged = String(origCol.defaultValue ?? '') !== String(col.defaultValue ?? '');
      if (typeChanged || notNullChanged || defaultChanged) {
        warnings.push(`Column '${col.name}': SQLite does not natively support altering column types, NOT NULL or defaults without table recreation.`);
      }
    }
  }

  // SQLite has no ALTER for foreign keys
  const keys = (schema: TableSchema) =>
    JSON.stringify((schema.foreignKeys || []).map((f) => `${f.name}:${foreignKeySignature(f)}`).sort());
  if (keys(original) !== keys(current)) {
    warnings.push('Foreign keys: SQLite cannot change them without table recreation.');
  }

  // 7. Added and changed indexes
  for (const idx of current.indexes || []) {
    if (idx.type === 'PRIMARY') continue;
    const before = origIdxMap.get(idx.name);
    if (!before || indexSignature(before) !== indexSignature(idx)) {
      const colList = idx.columns.map((c) => `${escapeId(c.name)}${c.order ? ` ${c.order}` : ''}`).join(', ');
      const unique = idx.type === 'UNIQUE' ? 'UNIQUE ' : '';
      const partial = idx.partialPredicate ? ` WHERE ${idx.partialPredicate}` : '';
      statements.push(`CREATE ${unique}INDEX IF NOT EXISTS ${escapeId(idx.name)} ON ${currentTable} (${colList})${partial};`);
    }
  }

  if (warnings.length > 0) {
    for (const w of warnings) {
      statements.push(`-- Note: ${w}`);
    }
  }

  return {
    sql: statements.join('\n'),
    statements,
    isComplexAlter: false,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
