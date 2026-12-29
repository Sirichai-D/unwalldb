import type { TableSchema, DDLDiffResult } from '../types/designer';

function mapSqlTypeToBson(sqlType: string): string {
  const type = (sqlType || '').toUpperCase();
  if (/^INT|INTEGER|SMALLINT|TINYINT/i.test(type)) return 'int';
  if (/^BIGINT/i.test(type)) return 'long';
  if (/^REAL|FLOAT|DOUBLE|DECIMAL|NUMERIC/i.test(type)) return 'double';
  if (/^BOOL|BOOLEAN/i.test(type)) return 'bool';
  if (/^DATE|DATETIME|TIMESTAMP/i.test(type)) return 'date';
  if (/^OBJECTID/i.test(type)) return 'objectId';
  if (/^JSON|OBJECT/i.test(type)) return 'object';
  if (/^ARRAY/i.test(type)) return 'array';
  return 'string';
}

function buildJsonSchema(schema: TableSchema): Record<string, any> {
  const required: string[] = [];
  const properties: Record<string, { bsonType: string; description?: string }> = {};

  for (const col of schema.columns) {
    if (col.notNull) {
      required.push(col.name);
    }
    const prop: { bsonType: string; description?: string } = {
      bsonType: mapSqlTypeToBson(col.type),
    };
    if (col.comment) {
      prop.description = col.comment;
    }
    properties[col.name] = prop;
  }

  const jsonSchema: Record<string, any> = {
    bsonType: 'object',
  };

  if (required.length > 0) {
    jsonSchema.required = required;
  }
  jsonSchema.properties = properties;

  return jsonSchema;
}

export function generateMongoCreate(schema: TableSchema): DDLDiffResult {
  const jsonSchema = buildJsonSchema(schema);
  const statements: string[] = [];

  const createCmd = {
    validator: {
      $jsonSchema: jsonSchema,
    },
  };

  const createSql = `db.createCollection("${schema.tableName}", ${JSON.stringify(createCmd, null, 2)});`;
  statements.push(createSql);

  // Indexes
  for (const idx of schema.indexes || []) {
    if (idx.type === 'PRIMARY') continue;
    const indexSpec: Record<string, number> = {};
    for (const c of idx.columns) {
      indexSpec[c.name] = c.order === 'DESC' ? -1 : 1;
    }
    const options: Record<string, any> = { name: idx.name };
    if (idx.type === 'UNIQUE') options.unique = true;
    statements.push(`db.${schema.tableName}.createIndex(${JSON.stringify(indexSpec)}, ${JSON.stringify(options)});`);
  }

  return {
    sql: statements.join('\n\n'),
    statements,
    isComplexAlter: false,
  };
}

export function generateMongoAlter(original: TableSchema, current: TableSchema): DDLDiffResult {
  const statements: string[] = [];
  const jsonSchema = buildJsonSchema(current);

  const collModCmd = {
    collMod: current.tableName,
    validator: {
      $jsonSchema: jsonSchema,
    },
    validationLevel: 'moderate',
  };

  const alterSql = `db.runCommand(${JSON.stringify(collModCmd, null, 2)});`;
  statements.push(alterSql);

  // Index changes
  const origIdxMap = new Map((original.indexes || []).map((i) => [i.name, i]));
  const currIdxMap = new Map((current.indexes || []).map((i) => [i.name, i]));

  for (const origIdx of original.indexes || []) {
    if (origIdx.type === 'PRIMARY') continue;
    if (!currIdxMap.has(origIdx.name)) {
      statements.push(`db.${current.tableName}.dropIndex("${origIdx.name}");`);
    }
  }

  for (const idx of current.indexes || []) {
    if (idx.type === 'PRIMARY') continue;
    if (!origIdxMap.has(idx.name)) {
      const indexSpec: Record<string, number> = {};
      for (const c of idx.columns) {
        indexSpec[c.name] = c.order === 'DESC' ? -1 : 1;
      }
      const options: Record<string, any> = { name: idx.name };
      if (idx.type === 'UNIQUE') options.unique = true;
      statements.push(`db.${current.tableName}.createIndex(${JSON.stringify(indexSpec)}, ${JSON.stringify(options)});`);
    }
  }

  return {
    sql: statements.join('\n\n'),
    statements,
    isComplexAlter: false,
  };
}
