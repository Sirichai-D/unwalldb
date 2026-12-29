import type { TableSchema, TableColumnDefinition, TableIndexDefinition, DDLDiffResult } from '../types/designer';
import { afterColumnRenames, primaryKeyColumns, indexSignature, foreignKeySignature } from './definitions';

function escapeId(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

function escapeString(val: string): string {
  return `'${val.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

function primaryKeyList(columns: TableColumnDefinition[]): string {
  return primaryKeyColumns(columns)
    .map((c) => `${escapeId(c.name)}${c.primaryKeyPrefix ? `(${c.primaryKeyPrefix})` : ''}`)
    .join(', ');
}

/** `name (columns)` and the comment, for both CREATE TABLE and ALTER TABLE */
function indexBody(idx: TableIndexDefinition): string {
  // these two take no direction
  const ordered = idx.type !== 'FULLTEXT' && idx.type !== 'SPATIAL';
  const columns = idx.columns
    .map((c) => `${escapeId(c.name)}${c.prefixLength ? `(${c.prefixLength})` : ''}${ordered && c.order ? ` ${c.order}` : ''}`)
    .join(', ');
  return `${escapeId(idx.name)} (${columns})${idx.comment ? ` COMMENT ${escapeString(idx.comment)}` : ''}`;
}

export function formatMySQLColumn(col: TableColumnDefinition): string {
  let typeStr = (col.type || 'VARCHAR').toUpperCase();
  if (col.length !== undefined && col.length !== '' && col.length !== null) {
    if (col.decimals !== undefined && col.decimals !== null && Number(col.decimals) > 0) {
      typeStr += `(${col.length},${col.decimals})`;
    } else {
      typeStr += `(${col.length})`;
    }
  }

  // Each attribute only where the type accepts it: the designer keeps them when the type is changed
  const numeric = /^(TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT|DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL)\b/.test(typeStr);
  if (numeric && col.unsigned && !typeStr.includes('UNSIGNED')) typeStr += ' UNSIGNED';
  if (numeric && col.zerofill && !typeStr.includes('ZEROFILL')) typeStr += ' ZEROFILL';
  if (col.collation && /^(CHAR|VARCHAR|TINYTEXT|TEXT|MEDIUMTEXT|LONGTEXT|ENUM|SET)\b/.test(typeStr)) {
    typeStr += ` COLLATE ${col.collation}`;
  }

  const parts = [escapeId(col.name), typeStr];
  if (col.generationExpression) {
    // takes no DEFAULT, AUTO_INCREMENT or ON UPDATE
    parts.push(`GENERATED ALWAYS AS (${col.generationExpression}) ${col.generatedStored ? 'STORED' : 'VIRTUAL'}`);
    if (col.notNull) parts.push('NOT NULL');
    if (col.comment) parts.push(`COMMENT ${escapeString(col.comment)}`);
    return parts.join(' ');
  }
  if (col.notNull) {
    parts.push('NOT NULL');
  }
  if (col.autoIncrement) {
    parts.push('AUTO_INCREMENT');
  }
  if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
    const def = String(col.defaultValue).trim();
    if (/^(CURRENT_TIMESTAMP(\(\d*\))?|NOW\(\d*\)|NULL)$/i.test(def) || def.startsWith("'") || /^\(.*\)$/s.test(def)) {
      parts.push(`DEFAULT ${def}`);
    } else {
      parts.push(`DEFAULT ${escapeString(def)}`);
    }
  }
  if (col.onUpdate && /^(TIMESTAMP|DATETIME)\b/.test(typeStr)) {
    parts.push(`ON UPDATE ${col.onUpdate}`);
  }
  if (col.comment) {
    parts.push(`COMMENT ${escapeString(col.comment)}`);
  }
  return parts.join(' ');
}

export function generateMySQLCreate(schema: TableSchema): DDLDiffResult {
  const lines: string[] = [];

  // Automatic MySQL 65,535-byte row-size overflow protection (without mutating schema.columns)
  const charsetLower = (schema.charset || 'utf8mb4').toLowerCase();
  const bytesPerChar =
    charsetLower === 'latin1' ||
    charsetLower === 'ascii' ||
    charsetLower === 'tis620' ||
    charsetLower === 'cp1252' ||
    charsetLower === 'binary'
      ? 1
      : charsetLower === 'utf8' || charsetLower === 'utf8mb3'
      ? 3
      : 4;

  const isVarOrChar = (type: string) =>
    type === 'VARCHAR' || type === 'NVARCHAR' || type === 'CHARACTER VARYING' || type === 'CHAR';
  const isVarPromoteCandidate = (type: string) =>
    type === 'VARCHAR' || type === 'NVARCHAR' || type === 'CHARACTER VARYING';
  const isPointerType = (type: string) =>
    type === 'TEXT' ||
    type === 'MEDIUMTEXT' ||
    type === 'LONGTEXT' ||
    type === 'TINYTEXT' ||
    type === 'BLOB' ||
    type === 'MEDIUMBLOB' ||
    type === 'LONGBLOB' ||
    type === 'TINYBLOB' ||
    type === 'JSON' ||
    type === 'GEOMETRY';

  const estimateRowBytes = (cols: TableColumnDefinition[]): number => {
    let total = 0;
    for (const col of cols) {
      const upper = (col.type || 'VARCHAR').trim().toUpperCase();
      if (isVarOrChar(upper) && col.length !== undefined && col.length !== null && !isNaN(Number(col.length))) {
        total += Number(col.length) * bytesPerChar + 2;
      } else if (isPointerType(upper)) {
        total += 12;
      } else {
        total += 8;
      }
    }
    return total;
  };

  const workingColumns: TableColumnDefinition[] = schema.columns.map((c) => ({ ...c }));
  let currentBytes = estimateRowBytes(workingColumns);

  if (currentBytes > 65500) {
    const indexedCols = new Set<string>();
    for (const col of workingColumns) {
      if (col.primaryKey) indexedCols.add(col.name);
    }
    for (const idx of schema.indexes || []) {
      for (const ic of idx.columns || []) {
        indexedCols.add(ic.name);
      }
    }

    let candidateIndices = workingColumns
      .map((col, idx) => ({ col, idx }))
      .filter(
        ({ col }) =>
          isVarPromoteCandidate((col.type || 'VARCHAR').trim().toUpperCase()) &&
          !indexedCols.has(col.name) &&
          col.length !== undefined &&
          col.length !== null &&
          !isNaN(Number(col.length))
      )
      .sort((a, b) => Number(b.col.length) - Number(a.col.length))
      .map((x) => x.idx);

    if (candidateIndices.length === 0) {
      candidateIndices = workingColumns
        .map((col, idx) => ({ col, idx }))
        .filter(
          ({ col }) =>
            isVarPromoteCandidate((col.type || 'VARCHAR').trim().toUpperCase()) &&
            !col.primaryKey &&
            col.length !== undefined &&
            col.length !== null &&
            !isNaN(Number(col.length))
        )
        .sort((a, b) => Number(b.col.length) - Number(a.col.length))
        .map((x) => x.idx);
    }

    for (const idx of candidateIndices) {
      if (currentBytes <= 65500) break;
      const target = workingColumns[idx];
      const oldContribution = Number(target.length) * bytesPerChar + 2;
      workingColumns[idx] = {
        ...target,
        type: 'TEXT',
        length: undefined,
        decimals: undefined,
        defaultValue: null,
      };
      currentBytes = currentBytes - oldContribution + 12;
    }
  }

  // 1. Column definitions
  for (const col of workingColumns) {
    lines.push(`  ${formatMySQLColumn(col)}`);
  }

  // 2. Primary Key
  const pks = primaryKeyList(workingColumns);
  if (pks) {
    lines.push(`  PRIMARY KEY (${pks})`);
  }

  // 3. Indexes
  for (const idx of schema.indexes || []) {
    if (idx.type === 'PRIMARY') continue;
    const idxKeyword =
      idx.type === 'UNIQUE'
        ? 'UNIQUE KEY'
        : idx.type === 'FULLTEXT'
        ? 'FULLTEXT KEY'
        : idx.type === 'SPATIAL'
        ? 'SPATIAL KEY'
        : 'KEY';
    lines.push(`  ${idxKeyword} ${indexBody(idx)}`);
  }

  // 4. Foreign Keys
  for (const fk of schema.foreignKeys || []) {
    const localCols = fk.columns.map(escapeId).join(', ');
    const refCols = fk.referencedColumns.map(escapeId).join(', ');
    const onDel = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : '';
    const onUpd = fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : '';
    lines.push(
      `  CONSTRAINT ${escapeId(fk.name)} FOREIGN KEY (${localCols}) REFERENCES ${escapeId(fk.referencedTable)} (${refCols})${onDel}${onUpd}`
    );
  }

  // 5. Table Options
  const tableOpts: string[] = [];
  tableOpts.push(`ENGINE=${schema.engine || 'InnoDB'}`);
  tableOpts.push(`DEFAULT CHARSET=${schema.charset || 'utf8mb4'}`);
  if (schema.collation) {
    tableOpts.push(`COLLATE=${schema.collation}`);
  }
  if (schema.comment) {
    tableOpts.push(`COMMENT=${escapeString(schema.comment)}`);
  }

  const sql = `CREATE TABLE ${escapeId(schema.tableName)} (\n${lines.join(',\n')}\n) ${tableOpts.join(' ')};`;
  return {
    sql,
    statements: [sql],
    isComplexAlter: false,
  };
}

export function generateMySQLAlter(original: TableSchema, current: TableSchema): DDLDiffResult {
  const statements: string[] = [];
  const warnings: string[] = [];
  const currentTable = escapeId(current.tableName);
  const origTable = escapeId(original.tableName);

  // 1. Rename table if needed
  if (original.tableName !== current.tableName) {
    statements.push(`ALTER TABLE ${origTable} RENAME TO ${currentTable};`);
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
      statements.push(`ALTER TABLE ${currentTable} ADD COLUMN ${formatMySQLColumn(col)};`);
    }
  }

  // 5. Modified columns
  for (const col of current.columns) {
    const origCol = origColMap.get(col.name);

    if (origCol) {
      const typeChanged = (origCol.type || '').toUpperCase() !== (col.type || '').toUpperCase();
      const lengthChanged = String(origCol.length || '') !== String(col.length || '');
      const decimalsChanged = Number(origCol.decimals || 0) !== Number(col.decimals || 0);
      const attributesChanged =
        Boolean(origCol.unsigned) !== Boolean(col.unsigned) ||
        Boolean(origCol.zerofill) !== Boolean(col.zerofill) ||
        (origCol.onUpdate || '') !== (col.onUpdate || '') ||
        (origCol.collation || '') !== (col.collation || '');
      const notNullChanged = origCol.notNull !== col.notNull;
      const autoIncChanged = origCol.autoIncrement !== col.autoIncrement;
      const defaultChanged = String(origCol.defaultValue ?? '') !== String(col.defaultValue ?? '');
      const commentChanged = (origCol.comment || '') !== (col.comment || '');

      if (typeChanged || lengthChanged || decimalsChanged || attributesChanged || notNullChanged || autoIncChanged || defaultChanged || commentChanged) {
        if (col.generated || origCol.generated) {
          const warning = `Column '${col.name}' is generated: change it by hand, its expression would be lost.`;
          warnings.push(warning);
          statements.push(`-- Note: ${warning.replace(/[\r\n]+/g, ' ')}`);
        } else {
          statements.push(`ALTER TABLE ${currentTable} MODIFY COLUMN ${formatMySQLColumn(col)};`);
        }
      }
    }
  }

  // 6. Primary Key changes
  const origPks = primaryKeyList(original.columns);
  const currPks = primaryKeyList(current.columns);

  if (origPks !== currPks) {
    const names = (columns: TableColumnDefinition[]) => columns.filter((c) => c.primaryKey).map((c) => c.name).sort().join('\n');
    if (origPks && currPks && names(original.columns) === names(current.columns)) {
      // in one statement, or an AUTO_INCREMENT column is left without its key in between
      statements.push(`ALTER TABLE ${currentTable} DROP PRIMARY KEY, ADD PRIMARY KEY (${currPks});`);
    } else {
      if (origPks) {
        statements.push(`ALTER TABLE ${currentTable} DROP PRIMARY KEY;`);
      }
      if (currPks) {
        statements.push(`ALTER TABLE ${currentTable} ADD PRIMARY KEY (${currPks});`);
      }
    }
  }

  // 7. Foreign keys that are gone or changed go first: they can hold an index about to be rebuilt
  const origFkMap = new Map((original.foreignKeys || []).map((f) => [f.name, foreignKeySignature(f)]));
  const currFkMap = new Map((current.foreignKeys || []).map((f) => [f.name, foreignKeySignature(f)]));

  for (const origFk of original.foreignKeys || []) {
    if (currFkMap.get(origFk.name) !== origFkMap.get(origFk.name)) {
      statements.push(`ALTER TABLE ${currentTable} DROP FOREIGN KEY ${escapeId(origFk.name)};`);
    }
  }

  // 8. Indexes (drop removed, add new, rebuild changed)
  const origIdxMap = new Map((original.indexes || []).map((i) => [i.name, indexSignature(i)]));
  const currIdxMap = new Map((current.indexes || []).map((i) => [i.name, i]));

  for (const origIdx of original.indexes || []) {
    if (origIdx.type === 'PRIMARY') continue;
    if (!currIdxMap.has(origIdx.name)) {
      statements.push(`ALTER TABLE ${currentTable} DROP INDEX ${escapeId(origIdx.name)};`);
    }
  }

  for (const idx of current.indexes || []) {
    if (idx.type === 'PRIMARY') continue;
    const before = origIdxMap.get(idx.name);
    if (before === indexSignature(idx)) continue;
    const idxKeyword =
      idx.type === 'UNIQUE'
        ? 'UNIQUE INDEX'
        : idx.type === 'FULLTEXT'
        ? 'FULLTEXT INDEX'
        : idx.type === 'SPATIAL'
        ? 'SPATIAL INDEX'
        : 'INDEX';
    const drop = before === undefined ? '' : `DROP INDEX ${escapeId(idx.name)}, `;
    statements.push(`ALTER TABLE ${currentTable} ${drop}ADD ${idxKeyword} ${indexBody(idx)};`);
  }

  for (const fk of current.foreignKeys || []) {
    if (origFkMap.get(fk.name) !== currFkMap.get(fk.name)) {
      const localCols = fk.columns.map(escapeId).join(', ');
      const refCols = fk.referencedColumns.map(escapeId).join(', ');
      const onDel = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : '';
      const onUpd = fk.onUpdate ? ` ON UPDATE ${fk.onUpdate}` : '';
      statements.push(
        `ALTER TABLE ${currentTable} ADD CONSTRAINT ${escapeId(fk.name)} FOREIGN KEY (${localCols}) REFERENCES ${escapeId(fk.referencedTable)} (${refCols})${onDel}${onUpd};`
      );
    }
  }

  // 9. Table comment or options
  if (current.comment && current.comment !== original.comment) {
    statements.push(`ALTER TABLE ${currentTable} COMMENT = ${escapeString(current.comment)};`);
  }

  return {
    sql: statements.join('\n'),
    statements,
    isComplexAlter: false,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
