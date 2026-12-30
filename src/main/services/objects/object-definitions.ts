/**
 * An existing view, routine or trigger as its CREATE statement, and saving an edited one.
 * The statement is never taken apart into form fields: what the server says is what is edited.
 */
import type { DatabaseDialect } from '../../../shared/types/connection';
import type { ObjectDefinition, ObjectDefinitionKind } from '../../../shared/types/server-objects';
import type { ActiveSession } from '../connection/connection-manager';
import { stripLeadingComments, toSplitDialect } from '../../../shared/sql/statement-splitter';

const mysqlId = (name: string) => `\`${name.replace(/`/g, '``')}\``;
const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;
/** As the object list names it: `schema.name` outside public */
const PG_NAME = (schema: string, name: string) =>
  `CASE WHEN ${schema} = 'public' THEN ${name} ELSE ${schema} || '.' || ${name} END`;

export async function readDefinitions(
  session: ActiveSession,
  kind: ObjectDefinitionKind,
  name: string,
  database?: string
): Promise<ObjectDefinition[]> {
  const { adapter } = session;
  const dialect: DatabaseDialect = session.profile.dialect;
  const rows = async (sql: string, params?: unknown[]) => (await adapter.query<any>(sql, params)).rows;

  if (dialect === 'sqlite') {
    if (kind === 'routine') return [];
    const found = await rows(
      `SELECT name, tbl_name, sql FROM ${quoted(database || 'main')}.sqlite_master WHERE type = ? AND name = ? COLLATE NOCASE`,
      [kind, name]
    );
    return found.map((r) => ({ type: kind, name: r.name, database, table: kind === 'trigger' ? r.tbl_name : undefined, ddl: r.sql }));
  }

  if (dialect === 'postgres') {
    if (kind === 'view') {
      const found = await rows(
        `SELECT n.nspname AS schema, c.relname AS name, c.reloptions AS options, pg_get_viewdef(c.oid, true) AS body
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind = 'v' AND ${PG_NAME('n.nspname', 'c.relname')} = $1`,
        [name]
      );
      return found.map((r) => ({
        type: 'view',
        name: r.name,
        schema: r.schema,
        database,
        ddl: `CREATE OR REPLACE VIEW ${quoted(r.schema)}.${quoted(r.name)}${
          r.options?.length ? ` WITH (${r.options.join(', ')})` : ''
        } AS\n${r.body}`,
      }));
    }
    if (kind === 'routine') {
      const found = await rows(
        `SELECT n.nspname AS schema, p.proname AS name, p.prokind AS kind,
                pg_get_function_identity_arguments(p.oid) AS args, pg_get_functiondef(p.oid) AS ddl
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prokind IN ('f', 'p', 'w') AND ${PG_NAME('n.nspname', 'p.proname')} = $1
         ORDER BY args`,
        [name]
      );
      return found.map((r) => ({
        type: r.kind === 'p' ? 'procedure' : 'function',
        name: r.name,
        schema: r.schema,
        identity: r.args,
        database,
        ddl: r.ddl,
      }));
    }
    const found = await rows(
      `SELECT n.nspname AS schema, t.tgname AS name, c.relname AS table, pg_get_triggerdef(t.oid) AS ddl
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE NOT t.tgisinternal AND ${PG_NAME('n.nspname', 't.tgname')} = $1
       ORDER BY c.relname`,
      [name]
    );
    return found.map((r) => ({ type: 'trigger', name: r.name, schema: r.schema, table: r.table, database, ddl: r.ddl }));
  }

  if (dialect !== 'mysql') return [];
  const db = database || session.profile.database || '';
  const show = async (what: string, object: string, column: string) => {
    const [row] = await rows(`SHOW CREATE ${what} ${mysqlId(db)}.${mysqlId(object)}`);
    const ddl = row?.[column];
    if (!ddl) throw new Error(`The server does not show the code of ${object}: this account lacks the privilege`);
    return { ddl: String(ddl), sqlMode: row.sql_mode as string | undefined };
  };

  if (kind === 'view') {
    const found = await rows(
      'SELECT TABLE_NAME AS name FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [db, name]
    );
    if (!found.length) return [];
    const { ddl } = await show('VIEW', name, 'Create View');
    return [{ type: 'view', name, database: db, ddl: ddl.replace(/^CREATE\s+/i, 'CREATE OR REPLACE ') }];
  }
  if (kind === 'routine') {
    const found = await rows(
      'SELECT ROUTINE_TYPE AS type FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_NAME = ?',
      [db, name]
    );
    const definitions: ObjectDefinition[] = [];
    for (const r of found) {
      const type = String(r.type).toUpperCase() === 'PROCEDURE' ? 'procedure' : 'function';
      const column = type === 'procedure' ? 'Create Procedure' : 'Create Function';
      definitions.push({ type, name, database: db, ...(await show(type.toUpperCase(), name, column)) });
    }
    return definitions;
  }
  const found = await rows(
    'SELECT EVENT_OBJECT_TABLE AS tbl FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? AND TRIGGER_NAME = ?',
    [db, name]
  );
  if (!found.length) return [];
  return [{ type: 'trigger', name, database: db, table: found[0].tbl, ...(await show('TRIGGER', name, 'SQL Original Statement')) }];
}

const NAME = '(?:`(?:``|[^`])*`|"(?:""|[^"])*"|\\[[^\\]]*\\]|[^\\s(."`\\[\\]@=]+)';
const ACCOUNT = `(?:CURRENT_USER(?:\\(\\))?|(?:'[^']*'|${NAME})\\s*@\\s*(?:'[^']*'|${NAME}))`;
const MODIFIERS = `(?:(?:OR\\s+REPLACE|ALGORITHM\\s*=\\s*\\w+|DEFINER\\s*=\\s*${ACCOUNT}|SQL\\s+SECURITY\\s+\\w+|CONSTRAINT|RECURSIVE)\\s+)*`;

const bare = (name: string, dialect: DatabaseDialect) => {
  const quote = name[0];
  if (quote === '`' || quote === '"') return name.slice(1, -1).split(quote + quote).join(quote);
  if (quote === '[') return name.slice(1, -1);
  return dialect === 'postgres' ? name.toLowerCase() : name;
};

/**
 * The text must create exactly the object it replaces: another name, kind or schema would leave the
 * original and could overwrite a different object. Checked before anything is changed.
 * Returns the text without leading comments and where the (qualified) name is in it.
 */
export function assertCreates(sql: string, current: ObjectDefinition, dialect: DatabaseDialect) {
  const code = stripLeadingComments(sql, toSplitDialect(dialect));
  const header = new RegExp(
    `^(CREATE\\s+${MODIFIERS}${current.type}\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?)(?:(${NAME})\\s*\\.\\s*)?(${NAME})`,
    'i'
  ).exec(code);
  const refuse = () => {
    const full = current.schema ? `${current.schema}.${current.name}` : current.name;
    throw new Error(
      `Nothing was changed: the text must be a CREATE ${current.type.toUpperCase()} statement of ${full}. To rename it, create a new object instead.`
    );
  };
  if (!header) refuse();
  const [all, before, qualifier, name] = header!;
  const same = (a: string, b: string) => (dialect === 'sqlite' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!same(bare(name, dialect), current.name)) refuse();
  // PostgreSQL names a trigger's schema through its table
  if (!(dialect === 'postgres' && current.type === 'trigger')) {
    const owner = dialect === 'postgres' ? current.schema! : current.database || 'main';
    // an unqualified PostgreSQL name would be created wherever search_path points
    if (qualifier ? !same(bare(qualifier, dialect), owner) : dialect === 'postgres') refuse();
  }
  return { code, start: before.length, end: all.length };
}

/** The account a MySQL definition runs as, when it is not the one connected */
export async function foreignDefiner(session: ActiveSession, ddl: string): Promise<string | undefined> {
  const match = /\bDEFINER\s*=\s*`((?:``|[^`])*)`@`((?:``|[^`])*)`/i.exec(ddl);
  if (!match) return undefined;
  const definer = `${match[1]}@${match[2]}`.replace(/``/g, '`');
  const [row] = (await session.adapter.query<any>('SELECT CURRENT_USER() AS me')).rows;
  return row?.me === definer ? undefined : definer;
}

interface RoutineGrant {
  user: string;
  host: string;
  privileges: string;
}

/** Grants on one routine, which DROP removes; undefined when this account may not read them */
export async function routineGrants(session: ActiveSession, current: ObjectDefinition): Promise<RoutineGrant[] | undefined> {
  try {
    const res = await session.adapter.query<any>(
      `SELECT User AS user, Host AS host, Proc_priv AS privileges FROM mysql.procs_priv
       WHERE Db = ? AND Routine_name = ? AND Routine_type = ?
         AND (CONCAT(User, '@', Host) <> CURRENT_USER() OR FIND_IN_SET('Grant', Proc_priv))`,
      [current.database, current.name, current.type.toUpperCase()]
    );
    return res.rows.map((r) => ({ user: String(r.user), host: String(r.host), privileges: String(r.privileges) }));
  } catch {
    return undefined;
  }
}

async function saveMysql(session: ActiveSession, current: ObjectDefinition, sql: string): Promise<void> {
  const grants =
    current.type === 'procedure' || current.type === 'function' ? await routineGrants(session, current) : undefined;
  const conn = await (session.adapter as any).openDedicatedSession(current.database);
  const what = current.type.toUpperCase();
  const restoreGrants = async () => {
    const failed: string[] = [];
    for (const grant of grants ?? []) {
      const list = grant.privileges.split(',').filter(Boolean);
      const privileges = list.filter((p) => p !== 'Grant').join(', ') || 'USAGE';
      const statement = `GRANT ${privileges} ON ${what} ${mysqlId(current.database!)}.${mysqlId(current.name)} TO ${mysqlId(grant.user)}@${mysqlId(grant.host)}${list.includes('Grant') ? ' WITH GRANT OPTION' : ''}`;
      await conn.query(statement).catch(() => failed.push(statement));
    }
    if (failed.length) throw new Error(`These grants could not be restored, run them as an administrator:\n${failed.join(';\n')}`);
  };
  try {
    if (current.type === 'view') {
      await conn.query(sql);
      return;
    }
    if (current.sqlMode !== undefined) await conn.query('SET SESSION sql_mode = ?', [current.sqlMode]);
    if (current.type !== 'trigger') {
      // MySQL has no OR REPLACE here: create the new text under a scratch name before dropping anything
      const scratch = mysqlId(`unwalldb_trial_${Date.now().toString(36)}`);
      const { code, start, end } = assertCreates(sql, current, 'mysql');
      await conn.query(code.slice(0, start) + scratch + code.slice(end));
      await conn.query(`DROP ${what} ${scratch}`);
    }
    await conn.query(`DROP ${what} ${mysqlId(current.name)}`);
    try {
      await conn.query(sql);
    } catch (err: any) {
      try {
        await conn.query(current.ddl);
      } catch (restoreError: any) {
        throw new Error(
          `${err.message}. The original ${current.type} could NOT be restored (${restoreError.message}). Its code was:\n${current.ddl}`
        );
      }
      await restoreGrants();
      throw new Error(`${err.message}. The original ${current.type} is unchanged.`);
    }
    await restoreGrants();
  } finally {
    await conn.close();
  }
}

async function savePostgres(session: ActiveSession, current: ObjectDefinition, sql: string): Promise<void> {
  if (current.type !== 'trigger') {
    await session.adapter.query(sql);
    return;
  }
  const table = `${quoted(current.schema!)}.${quoted(current.table!)}`;
  const [row] = (
    await session.adapter.query<any>('SELECT tgenabled AS state FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2', [
      table,
      current.name,
    ])
  ).rows;
  const states: Record<string, string> = { D: 'DISABLE', R: 'ENABLE REPLICA', A: 'ENABLE ALWAYS' };
  const state = states[row?.state] ? `;\nALTER TABLE ${table} ${states[row.state]} TRIGGER ${quoted(current.name)}` : '';
  // one query string is one transaction: a failing CREATE leaves the original
  await session.adapter.query(`DROP TRIGGER ${quoted(current.name)} ON ${table};\n${sql.trim().replace(/;+$/, '')}${state};`);
}

async function saveSqlite(session: ActiveSession, current: ObjectDefinition, sql: string): Promise<void> {
  const { adapter } = session;
  if (current.database && current.database !== 'main') {
    throw new Error('Only objects of the main database can be edited');
  }
  // dropping a view drops its INSTEAD OF triggers with it
  const triggers =
    current.type === 'view'
      ? (await adapter.query<any>(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? COLLATE NOCASE`, [current.name])).rows
      : [];
  await adapter.query('SAVEPOINT unwalldb_definition');
  try {
    await adapter.query(`DROP ${current.type.toUpperCase()} ${quoted(current.name)}`);
    await adapter.query(sql);
    for (const trigger of triggers) await adapter.query(trigger.sql);
    await adapter.query('RELEASE unwalldb_definition');
  } catch (err) {
    await adapter.query('ROLLBACK TO unwalldb_definition');
    await adapter.query('RELEASE unwalldb_definition');
    throw err;
  }
}

export async function replaceDefinition(session: ActiveSession, current: ObjectDefinition, sql: string): Promise<void> {
  const dialect = session.profile.dialect;
  if (dialect === 'mysql') return saveMysql(session, current, sql);
  if (dialect === 'postgres') return savePostgres(session, current, sql);
  return saveSqlite(session, current, sql);
}
