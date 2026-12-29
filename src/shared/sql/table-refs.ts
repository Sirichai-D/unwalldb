/** The tables a SQL text names: for autocomplete in the renderer and the AI schema context in main */
import type { DatabaseDialect } from '../types/connection';
import { maskSql, toSplitDialect } from './statement-splitter';

/** A table named by the statement, and the name it goes by there */
export interface SqlTableRef {
  name: string;
  alias?: string;
}

export const NAME = '(?:`[^`]*`|"[^"]*"|\\[[^\\]]*\\]|[\\w$\\u0080-\\uffff]+)';
const TABLE_NAME = new RegExp(`\\s*(${NAME}(?:\\.${NAME})*)(?:\\s+(?:AS\\s+)?(${NAME}))?`, 'iy');
const NEXT_IN_LIST = /\s*,/y;
/** Words that can follow a table name and are not its alias */
const NOT_ALIAS = new Set(
  'where join inner left right full cross natural on using group order having limit offset set values select union except intersect window for returning'.split(' ')
);
export const unquote = (name: string) => name.replace(/[`"[\]]/g, '');

/** Tables after FROM, JOIN, UPDATE and INTO, subqueries included */
export function tableRefs(statement: string, masked: string): SqlTableRef[] {
  const refs: SqlTableRef[] = [];
  for (const found of masked.matchAll(/\b(FROM|JOIN|UPDATE|INTO)\b/gi)) {
    let at = found.index + found[0].length;
    for (;;) {
      // read from the text: the mask blanks quoted names
      TABLE_NAME.lastIndex = at;
      const match = TABLE_NAME.exec(statement);
      if (!match) break;
      const [, name, alias] = match;
      const isAlias = alias !== undefined && !NOT_ALIAS.has(alias.toLowerCase());
      refs.push({ name: unquote(name), ...(isAlias ? { alias: unquote(alias) } : {}) });
      NEXT_IN_LIST.lastIndex = alias && !isAlias ? at + match[0].lastIndexOf(alias) : TABLE_NAME.lastIndex;
      if (!NEXT_IN_LIST.exec(statement)) break;
      at = NEXT_IN_LIST.lastIndex;
    }
  }
  return refs;
}

/** Every table the statements name, ALTER TABLE included, once each */
export function tablesInSql(sql: string, dialect: DatabaseDialect): string[] {
  const masked = maskSql(sql, toSplitDialect(dialect));
  const names = tableRefs(sql, masked).map((ref) => ref.name);
  for (const found of masked.matchAll(/\bALTER\s+TABLE\b(?:\s+IF\s+EXISTS\b)?(?:\s+ONLY\b)?/gi)) {
    TABLE_NAME.lastIndex = found.index + found[0].length;
    const match = TABLE_NAME.exec(sql);
    if (match) names.push(unquote(match[1]));
  }
  return [...new Set(names)];
}

/** The table or view `name` means, also when its schema is left out */
export function findTableName(name: string, known: string[]): string | undefined {
  const wanted = name.toLowerCase();
  const short = wanted.slice(wanted.lastIndexOf('.') + 1);
  return (
    known.find((k) => k.toLowerCase() === wanted) ??
    known.find((k) => k.toLowerCase() === short || k.toLowerCase().endsWith(`.${wanted}`))
  );
}
