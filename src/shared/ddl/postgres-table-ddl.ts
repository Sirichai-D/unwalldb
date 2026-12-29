import type { TableSchema, TableColumnDefinition, TableIndexDefinition, DDLDiffResult } from '../types/designer';
import { afterColumnRenames, primaryKeyColumns, indexSignature, foreignKeySignature } from './definitions';

function escapeId(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function escapeTableRef(name: string): string {
  const trimmed = (name || '').trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx !== -1) {
    const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"');
    const schema = unquote(trimmed.slice(0, dotIdx));
    const table = unquote(trimmed.slice(dotIdx + 1));
    return schema ? `${escapeId(schema)}.${escapeId(table)}` : escapeId(table);
  }
  return escapeId(trimmed);
}

function bareTableName(name: string): string {
  const trimmed = (name || '').trim();
  const dotIdx = trimmed.indexOf('.');
  const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"');
  return dotIdx !== -1 ? unquote(trimmed.slice(dotIdx + 1)) : unquote(trimmed);
}

function escapeString(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

/** Type names are case-insensitive unless quoted, as an enum called "Mood" is */
function typeName(type: string): string {
  return type.includes('"') ? type : type.toUpperCase();
}

/** What the server wrote goes back as it is; of what was typed, only what reads as SQL */
function defaultSql(col: TableColumnDefinition): string {
  const def = String(col.defaultValue).trim();
  const isSql =
    col.defaultIsExpression ||
    /^(NULL|(CURRENT_\w+|LOCALTIME(STAMP)?)(\(\d*\))?)$/i.test(def) ||
    def.startsWith("'") ||
    /^([a-z_][\w.]*)?\(.*\)$/is.test(def);
  return isSql ? def : escapeString(def);
}

function createIndex(idx: TableIndexDefinition, table: string): string {
  // only a btree has a direction
  const ordered = !idx.method || idx.method === 'BTREE';
  const columns = idx.columns
    .map((c) => {
      const key = c.expression ? c.name : escapeId(c.name);
      return `${key}${ordered && c.order ? ` ${c.order}` : ''}${c.nulls ? ` NULLS ${c.nulls}` : ''}`;
    })
    .join(', ');
  const unique = idx.type === 'UNIQUE' ? 'UNIQUE ' : '';
  const method = idx.method ? ` USING ${idx.method}` : '';
  const partial = idx.partialPredicate ? ` WHERE ${idx.partialPredicate}` : '';
  return `CREATE ${unique}INDEX ${escapeId(idx.name)} ON ${table}${method} (${columns})${partial};`;
}

export function formatPostgresColumn(col: TableColumnDefinition): string {
  let typeStr = typeName(col.type || 'VARCHAR');

  if (col.autoIncrement) {
    if (typeStr.includes('BIG')) {
      typeStr = 'BIGSERIAL';
    } else if (typeStr.includes('SMALL')) {
      typeStr = 'SMALLSERIAL';
    } else {
      typeStr = 'SERIAL';
    }
  } else if (col.length !== undefined && col.length !== '' && col.length !== null) {
    if (col.decimals !== undefined && col.decimals !== null && Number(col.decimals) > 0) {
      typeStr += `(${col.length}, ${col.decimals})`;
    } else {
      typeStr += `(${col.length})`;
    }
  }

  const parts = [escapeId(col.name), typeStr];
  if (col.generationExpression) {
    parts.push(`GENERATED ALWAYS AS (${col.generationExpression}) ${col.generatedStored === false ? 'VIRTUAL' : 'STORED'}`);
    if (col.notNull) parts.push('NOT NULL');
    return parts.join(' ');
  }
  if (col.notNull && !typeStr.includes('SERIAL')) {
    parts.push('NOT NULL');
  }
  if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '' && !typeStr.includes('SERIAL')) {
    parts.push(`DEFAULT ${defaultSql(col)}`);
  }
  return parts.join(' ');
}

export function generatePostgresCreate(schema: TableSchema): DDLDiffResult {
  const tableLines: string[] = [];
  const currentTable = escapeTableRef(schema.tableName);
  const bareCurrent = bareTableName(schema.tableName);

  // 1. Column definitions
  for (const col of schema.columns) {
    tableLines.push(`  ${formatPostgresColumn(col)}`);
  }

  // 2. Primary Key
  const pks = primaryKeyColumns(schema.columns).map((c) => escapeId(c.name));
  if (pks.length > 0) {
    tableLines.push(`  CONSTRAINT ${escapeId(`${bareCurrent}_pkey`)} PRIMARY KEY (${pks.join(', ')})`);
  }

  // 3. Foreign Keys
  for (const fk of schema.foreignKeys || []) {
    const localCols = fk.columns.map(escapeId).join(', ');
    const refCols = fk.referencedColumns.map(escapeId).join(', ');
    const onDel = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : '';
    const onUpd = fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : '';
    tableLines.push(
      `  CONSTRAINT ${escapeId(fk.name)} FOREIGN KEY (${localCols}) REFERENCES ${escapeTableRef(fk.referencedTable)} (${refCols})${onDel}${onUpd}`
    );
  }

  const createTableSql = `CREATE TABLE ${currentTable} (\n${tableLines.join(',\n')}\n);`;
  const allStatements: string[] = [createTableSql];

  // 4. Indexes (created as separate statements in Postgres)
  for (const idx of schema.indexes || []) {
    if (idx.type === 'PRIMARY') continue;
    allStatements.push(createIndex(idx, currentTable));
  }

  // 5. Comments
  if (schema.comment) {
    allStatements.push(`COMMENT ON TABLE ${currentTable} IS ${escapeString(schema.comment)};`);
  }
  for (const col of schema.columns) {
    if (col.comment) {
      allStatements.push(`COMMENT ON COLUMN ${currentTable}.${escapeId(col.name)} IS ${escapeString(col.comment)};`);
    }
  }

  return {
    sql: allStatements.join('\n'),
    statements: allStatements,
    isComplexAlter: false,
  };
}

export function generatePostgresAlter(original: TableSchema, current: TableSchema): DDLDiffResult {
  const statements: string[] = [];
  const warnings: string[] = [];
  const currentTable = escapeTableRef(current.tableName);
  const origTable = escapeTableRef(original.tableName);
  const bareOrig = bareTableName(original.tableName);
  const bareCurrent = bareTableName(current.tableName);

  // 1. Rename table
  if (original.tableName !== current.tableName) {
    statements.push(`ALTER TABLE ${origTable} RENAME TO ${escapeId(bareCurrent)};`);
  }

  // from here on the original goes by its new column names
  const renamedFrom = original;
  original = afterColumnRenames(original, current);
  const origColMap = new Map(original.columns.map((c) => [c.name, c]));
  const currColMap = new Map(current.columns.map((c) => [c.name, c]));

  // 2. Renamed columns
  for (const col of current.columns) {
    if (col.previousName && col.previousName !== col.name && renamedFrom.columns.some((c) => c.name === col.previousName)) {
      statements.push(
        `ALTER TABLE ${currentTable} RENAME COLUMN ${escapeId(col.previousName)} TO ${escapeId(col.name)};`
      );
    }
  }

  // 3. Dropped columns
  for (const origCol of original.columns) {
    const isStillPresent = currColMap.has(origCol.name);
    if (!isStillPresent) {
      statements.push(`ALTER TABLE ${currentTable} DROP COLUMN ${escapeId(origCol.name)};`);
    }
  }

  // 4. Added columns
  for (const col of current.columns) {
    if (!origColMap.has(col.name)) {
      statements.push(`ALTER TABLE ${currentTable} ADD COLUMN ${formatPostgresColumn(col)};`);
      if (col.comment) {
        statements.push(`COMMENT ON COLUMN ${currentTable}.${escapeId(col.name)} IS ${escapeString(col.comment)};`);
      }
    }
  }

  // 5. Modified columns
  for (const col of current.columns) {
    const origCol = origColMap.get(col.name);

    if (origCol) {
      const typeChanged = (origCol.type || '').toUpperCase() !== (col.type || '').toUpperCase() ||
                          String(origCol.length || '') !== String(col.length || '') ||
                          Number(origCol.decimals || 0) !== Number(col.decimals || 0);
      const notNullChanged = origCol.notNull !== col.notNull;
      const defaultChanged = String(origCol.defaultValue ?? '') !== String(col.defaultValue ?? '');
      const commentChanged = (origCol.comment || '') !== (col.comment || '');

      if (
        Boolean(origCol.generated) !== Boolean(col.generated) ||
        (origCol.generationExpression || '') !== (col.generationExpression || '')
      ) {
        const warning = `Column '${col.name}' is generated differently: change it by hand, its values would be lost.`;
        warnings.push(warning);
        statements.push(`-- Note: ${warning.replace(/[\r\n]+/g, ' ')}`);
      }

      if (typeChanged) {
        let typeStr = typeName(col.type);
        if (col.length !== undefined && col.length !== '' && col.length !== null) {
          if (col.decimals !== undefined && col.decimals !== null && Number(col.decimals) > 0) {
            typeStr += `(${col.length}, ${col.decimals})`;
          } else {
            typeStr += `(${col.length})`;
          }
        }
        statements.push(`ALTER TABLE ${currentTable} ALTER COLUMN ${escapeId(col.name)} TYPE ${typeStr};`);
      }
      if (notNullChanged) {
        if (col.notNull) {
          statements.push(`ALTER TABLE ${currentTable} ALTER COLUMN ${escapeId(col.name)} SET NOT NULL;`);
        } else {
          statements.push(`ALTER TABLE ${currentTable} ALTER COLUMN ${escapeId(col.name)} DROP NOT NULL;`);
        }
      }
      if (defaultChanged) {
        if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
          statements.push(`ALTER TABLE ${currentTable} ALTER COLUMN ${escapeId(col.name)} SET DEFAULT ${defaultSql(col)};`);
        } else {
          statements.push(`ALTER TABLE ${currentTable} ALTER COLUMN ${escapeId(col.name)} DROP DEFAULT;`);
        }
      }
      // IS '' removes the comment
      if (commentChanged) {
        statements.push(`COMMENT ON COLUMN ${currentTable}.${escapeId(col.name)} IS ${escapeString(col.comment || '')};`);
      }
    }
  }

  // 6. Primary Key changes
  const origPks = primaryKeyColumns(original.columns).map((c) => c.name);
  const currPks = primaryKeyColumns(current.columns).map((c) => c.name);
  const pksChanged = JSON.stringify(origPks) !== JSON.stringify(currPks);

  if (pksChanged) {
    if (origPks.length > 0) {
      statements.push(`ALTER TABLE ${currentTable} DROP CONSTRAINT IF EXISTS ${escapeId(`${bareOrig}_pkey`)};`);
    }
    if (currPks.length > 0) {
      const pkCols = currPks.map(escapeId).join(', ');
      statements.push(`ALTER TABLE ${currentTable} ADD CONSTRAINT ${escapeId(`${bareCurrent}_pkey`)} PRIMARY KEY (${pkCols});`);
    }
  }

  // 7. Foreign keys that are gone or changed go first: they can hold an index about to be rebuilt
  const origFkMap = new Map((original.foreignKeys || []).map((f) => [f.name, foreignKeySignature(f)]));
  const currFkMap = new Map((current.foreignKeys || []).map((f) => [f.name, foreignKeySignature(f)]));

  for (const origFk of original.foreignKeys || []) {
    if (currFkMap.get(origFk.name) !== origFkMap.get(origFk.name)) {
      statements.push(`ALTER TABLE ${currentTable} DROP CONSTRAINT ${escapeId(origFk.name)};`);
    }
  }

  // 8. Indexes (drop removed, add new, rebuild changed)
  const origIdxMap = new Map((original.indexes || []).map((i) => [i.name, indexSignature(i)]));
  const currIdxMap = new Map((current.indexes || []).map((i) => [i.name, i]));
  // an index lives in its table's schema
  const inSchema = currentTable.slice(0, currentTable.length - escapeId(bareCurrent).length);
  const dropIndex = (name: string) => `DROP INDEX IF EXISTS ${inSchema}${escapeId(name)};`;

  for (const origIdx of original.indexes || []) {
    if (origIdx.type === 'PRIMARY') continue;
    if (!currIdxMap.has(origIdx.name)) {
      statements.push(dropIndex(origIdx.name));
    }
  }

  for (const idx of current.indexes || []) {
    if (idx.type === 'PRIMARY') continue;
    const before = origIdxMap.get(idx.name);
    if (before === indexSignature(idx)) continue;
    if (before !== undefined) statements.push(dropIndex(idx.name));
    statements.push(createIndex(idx, currentTable));
  }

  for (const fk of current.foreignKeys || []) {
    if (origFkMap.get(fk.name) !== currFkMap.get(fk.name)) {
      const localCols = fk.columns.map(escapeId).join(', ');
      const refCols = fk.referencedColumns.map(escapeId).join(', ');
      const onDel = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : '';
      const onUpd = fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : '';
      statements.push(
        `ALTER TABLE ${currentTable} ADD CONSTRAINT ${escapeId(fk.name)} FOREIGN KEY (${localCols}) REFERENCES ${escapeTableRef(fk.referencedTable)} (${refCols})${onDel}${onUpd};`
      );
    }
  }

  // 9. Table comment
  if (current.comment && current.comment !== original.comment) {
    statements.push(`COMMENT ON TABLE ${currentTable} IS ${escapeString(current.comment)};`);
  }

  return {
    sql: statements.join('\n'),
    statements,
    isComplexAlter: false,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
