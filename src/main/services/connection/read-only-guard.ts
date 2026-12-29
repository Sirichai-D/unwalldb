/**
 * Read-Only mode: an allowlist of statements that only read, and the wrapper that applies it to every
 * adapter and connection handle of a read-only profile. Anything not recognised is blocked.
 * Writes made by a function a SELECT calls cannot be seen here: the server settings cover those.
 */
import type { DatabaseDialect } from '../../../shared/types/connection';
import {
  maskSql,
  splitSqlStatements,
  stripLeadingComments,
  toSplitDialect,
  type SplitDialect,
} from '../../../shared/sql/statement-splitter';

/**
 * True for `WITH ... INSERT/UPDATE/DELETE/MERGE`, including data-modifying CTE bodies.
 */
export function isDataModifyingCte(sql: string, dialect: SplitDialect = 'mysql'): boolean {
  const code = maskSql(sql, dialect).trim();
  if (!/^WITH\b/i.test(code)) return false;
  return /\bDELETE\b|\bINSERT\s+(?:\w+\s+){0,3}INTO\b|\bREPLACE\s+INTO\b|\bMERGE\s+INTO\b|\bUPDATE\b[\s\S]*?\bSET\b/i.test(
    code
  );
}

const WRITE_WORDS = /\b(INSERT|UPDATE|DELETE|REPLACE|MERGE|CREATE|ALTER|DROP|TRUNCATE|RENAME|GRANT|REVOKE|CALL|LOAD|INTO)\b/i;

// functions that write, or undo the server's read-only setting
const WRITING =
  'set_config|nextval|setval|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|lo_import|lo_export|lo_create|lo_unlink|dblink_exec';
const CALLS_WRITER = new RegExp(`\\b(${WRITING})\\s*\\(`, 'i');
const QUOTED_WRITER = new RegExp(`["\`](${WRITING})["\`]`, 'i');

/**
 * `code` has strings and comments blanked, but a quoted name is only visible in `raw`, where it is not
 * worth telling comments and strings apart: the quoted name alone is enough to refuse.
 */
function callsWritingFunction(raw: string, code: string): boolean {
  return CALLS_WRITER.test(code) || QUOTED_WRITER.test(raw);
}

const PRAGMAS_WITH_AN_ARGUMENT = new Set([
  'table_info', 'table_xinfo', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list',
  'foreign_key_check', 'quick_check', 'integrity_check',
]);
const PRAGMAS_WITHOUT = new Set([
  'database_list', 'foreign_keys', 'page_count', 'page_size', 'cache_size', 'journal_mode', 'encoding',
  'user_version', 'schema_version', 'collation_list', 'compile_options', 'function_list', 'table_list',
  'freelist_count', 'synchronous', 'auto_vacuum', 'busy_timeout',
]);

// what may stand in EXPLAIN (...) without running the statement
const PLAN_ONLY_OPTIONS =
  /^(\s*(VERBOSE|COSTS|BUFFERS|SETTINGS|WAL|TIMING|SUMMARY|FORMAT|SERIALIZE|MEMORY|GENERIC_PLAN)(\s+\w+)?\s*,?)*\s*$/i;

/** `raw` is one statement without leading comments, `code` the same with strings and comments blanked */
function onlyReads(raw: string, code: string, dialect: SplitDialect): boolean {
  const text = code.replace(/[\s;]+$/, '').replace(/^[\s(]+/, '');
  const word = /^[A-Za-z_]+/.exec(text)?.[0].toUpperCase();
  switch (word) {
    case 'SELECT':
    case 'WITH':
    case 'VALUES':
    case 'TABLE':
      // MySQL's INTO @variable writes nothing; INTO a table, OUTFILE or DUMPFILE does
      return !/\bINTO\b(?!\s*@)/i.test(text) && !(word === 'WITH' && isDataModifyingCte(text, dialect));
    case 'SHOW':
    case 'USE':
    case 'SAVEPOINT':
    case 'RELEASE':
      return true;
    case 'EXPLAIN':
    case 'DESCRIBE':
    case 'DESC': {
      let rest = text.slice(word.length).trimStart();
      let runs = false;
      const group = /^\(([^()]*)\)/.exec(rest);
      if (group && !/^\s*(SELECT|WITH|VALUES|TABLE)\b/i.test(group[1])) {
        // a quoted option name is blanked in `code`, so it shows in neither list
        runs = !PLAN_ONLY_OPTIONS.test(group[1]) || raw.slice(0, raw.indexOf(')') + 1).includes('"');
        rest = rest.slice(group[0].length).trimStart();
      }
      for (let option; (option = /^(ANALY[SZ]E|VERBOSE|QUERY\s+PLAN|FORMAT\s*=\s*\w*)\s*/i.exec(rest)); ) {
        if (/^ANALY/i.test(option[1])) runs = true;
        rest = rest.slice(option[0].length);
      }
      // SQLite applies some pragmas while preparing them
      if (dialect === 'sqlite' && /^PRAGMA\b/i.test(rest)) return onlyReads(rest, rest, dialect);
      return !runs || onlyReads(rest, rest, dialect);
    }
    case 'SET': {
      // PostgreSQL accepts quoted setting names, but quotes in the value are harmless there
      const quoted = dialect === 'mysql' ? /`/.test(raw) : /"/.test(raw.split(/=|\sTO\s/i)[0]);
      return (
        // the name must be visible: PostgreSQL accepts quoted setting names
        /^SET\s+(?:(?:SESSION|LOCAL)\s+)?[@A-Za-z_]/i.test(text) &&
        !/\b(GLOBAL|PERSIST|PERSIST_ONLY|PASSWORD)\b|\bDEFAULT\s+ROLE\b/i.test(text) &&
        !/read_only|read\s+write|U&/i.test(raw) &&
        !/read\s+write/i.test(text) &&
        !quoted
      );
    }
    case 'BEGIN':
      return /^BEGIN(\s+(WORK|TRANSACTION|DEFERRED|IMMEDIATE|EXCLUSIVE|ISOLATION|READ\s+ONLY)\b.*)?$/is.test(text) && !/read\s+write/i.test(text);
    case 'START':
      return /^START\s+TRANSACTION\b/i.test(text) && !/read\s+write/i.test(text);
    case 'COMMIT':
    case 'ROLLBACK':
    case 'END':
      return !/\bPREPARED\b/i.test(text);
    case 'PRAGMA': {
      if (dialect !== 'sqlite') return false;
      // a quoted argument or schema name is blank here, so what it contains does not matter
      const pragma = /^PRAGMA\s+(?:\w*\s*\.\s*)?(\w+)\s*(\([^()=]*\))?$/i.exec(text);
      if (!pragma) return false;
      const name = pragma[1].toLowerCase();
      return PRAGMAS_WITH_AN_ARGUMENT.has(name) || (!pragma[2] && PRAGMAS_WITHOUT.has(name));
    }
    default:
      return false;
  }
}

function sqlOnlyReads(sql: string, dialect: SplitDialect): boolean {
  return splitSqlStatements(sql, dialect).every((statement) => {
    const raw = stripLeadingComments(statement, dialect);
    const code = maskSql(raw, dialect);
    if (callsWritingFunction(raw, code)) return false;
    // one statement per piece; a `;` left over would hide a second one
    if (code.replace(/[\s;]+$/, '').includes(';')) return false;
    // MySQL runs the body of /*! */ only on a new enough server, so both readings must be harmless
    const withoutBodies = maskSql(raw, dialect, false);
    if (code !== withoutBodies) {
      if (WRITE_WORDS.test(code.replace(/\bINTO\s*@/gi, ' '))) return false;
      if (withoutBodies.trim() && !onlyReads(raw, withoutBodies, dialect)) return false;
    }
    return onlyReads(raw, code, dialect);
  });
}

const MONGO_READS = new Set([
  'find', 'aggregate', 'count', 'distinct', 'getMore', 'explain', 'listCollections', 'listDatabases',
  'listIndexes', 'listCommands', 'dbStats', 'collStats', 'dataSize', 'serverStatus', 'buildInfo',
  'hostInfo', 'getParameter', 'currentOp', 'connectionStatus', 'usersInfo', 'rolesInfo', 'ping',
  'hello', 'isMaster', 'top', 'getLog',
]);

/** True when an aggregation stage anywhere in `value` writes its result somewhere */
function writesOutput(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, inner]) => key === '$out' || key === '$merge' || writesOutput(inner));
}

function mongoOnlyReads(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  try {
    const parsed = JSON.parse(command);
    // the server takes the first key as the command's name
    return MONGO_READS.has(Object.keys(parsed)[0]) && !writesOutput(parsed);
  } catch {
    return false;
  }
}

export function readOnlyError(what = 'write or DDL statements are not allowed'): Error {
  return new Error(`Blocked by Read-Only mode: ${what} on this connection.`);
}

export function assertReadOnly(dialect: DatabaseDialect, sql: unknown): void {
  const reads =
    dialect === 'mongodb' ? mongoOnlyReads(sql) : typeof sql === 'string' && sqlOnlyReads(sql, toSplitDialect(dialect));
  if (!reads) throw readOnlyError();
}

/** Methods that take a statement, and where in their arguments it is */
const STATEMENT_ARGUMENT: Record<string, number> = {
  query: 0,
  queryWithCancelToken: 0,
  streamQuery: 0,
  queryDocuments: 0,
  queryInDatabase: 1,
};
/** Methods that hand out another way to the server, which is wrapped too */
const OPENS = new Set(['forDatabase', 'openDedicated', 'openDedicatedSession', 'openUtcSession']);

const wrappers = new WeakMap<object, object>();

/**
 * `target` (an adapter or a connection handle) with every statement checked first. The target's own
 * internal calls (session setup, cursors, cancel) stay on the target and are not checked.
 */
export function guardReadOnly<T extends object>(target: T, dialect: DatabaseDialect): T {
  const known = wrappers.get(target);
  if (known) return known as T;
  const wrapper = new Proxy(target, {
    get(obj, prop) {
      const value = (obj as any)[prop];
      if (typeof value !== 'function' || typeof prop !== 'string') return value;
      if (Object.hasOwn(STATEMENT_ARGUMENT, prop)) {
        return async (...args: unknown[]) => {
          assertReadOnly(dialect, args[STATEMENT_ARGUMENT[prop]]);
          return value.apply(obj, args);
        };
      }
      if (OPENS.has(prop)) {
        return (...args: unknown[]) => {
          const opened = value.apply(obj, args);
          return opened instanceof Promise
            ? opened.then((handle) => guardReadOnly(handle, dialect))
            : guardReadOnly(opened, dialect);
        };
      }
      return value.bind(obj);
    },
  });
  wrappers.set(target, wrapper);
  wrappers.set(wrapper, wrapper);
  return wrapper;
}
