/**
 * The sidebar names a PostgreSQL object outside `public` as `schema.name`; the schema comes separately,
 * because a dot can also be part of a name.
 */
export function bareObjectName(dialect: string, name: string, schema?: string): string {
  return dialect === 'postgres' && schema && schema !== 'public' && name.startsWith(`${schema}.`)
    ? name.slice(schema.length + 1)
    : name;
}

/** One identifier; a quote inside it is doubled. Anything but MySQL gets the ANSI double quote */
export const quoteIdentifier = (ident: string, dialect?: string): string =>
  dialect === 'mysql' ? `\`${ident.replace(/`/g, '``')}\`` : `"${ident.replace(/"/g, '""')}"`;

/** Quoted for DDL: `"schema"."name"` on PostgreSQL, the quoted name elsewhere */
export function quoteObjectName(dialect: string, name: string, schema?: string): string {
  const quoted = quoteIdentifier(bareObjectName(dialect, name, schema), dialect);
  return dialect === 'postgres' && schema ? `${quoteIdentifier(schema, dialect)}.${quoted}` : quoted;
}
