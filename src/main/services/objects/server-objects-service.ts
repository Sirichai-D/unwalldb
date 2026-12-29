/**
 * Server Objects & MongoDB Aggregation Service (Module 13)
 * Handles Views, Stored Procedures/Functions, Triggers, MySQL Scheduled Events,
 * and MongoDB Aggregation Pipeline execution with stage-by-stage preview.
 */

import type { DatabaseDialect } from '@shared/types/connection';
import type {
  ServerObjectType,
  ViewDefinition,
  RoutineDefinition,
  TriggerDefinition,
  EventDefinition,
  AggregationStage,
  AggregationStageOperator,
  AggregationRunOptions,
  AggregationRunResult,
  ServerObjectDDLResult,
  ServerObjectApplyResult,
  RoutineExecuteOptions,
  RoutineExecuteResult,
  ObjectDefinition,
  ObjectDefinitionKind,
  ObjectDefinitionResult,
  SaveDefinitionResult,
} from '@shared/types/server-objects';
import { readDefinitions, replaceDefinition, assertCreates, foreignDefiner, routineGrants } from './object-definitions';
import { ConnectionManager, type ActiveSession } from '../connection/connection-manager';
import { HistoryLogger } from '../logger/history-logger';

const SUPPORTED_AGGREGATION_OPERATORS: ReadonlySet<AggregationStageOperator> = new Set([
  '$match',
  '$group',
  '$project',
  '$sort',
  '$limit',
  '$lookup',
]);

/**
 * Quotes an identifier for the given SQL dialect.
 */
function quoteIdent(name: string, dialect: DatabaseDialect): string {
  if (dialect === 'mysql') {
    return `\`${name.replace(/`/g, '``')}\``;
  }
  return `"${name.replace(/"/g, '""')}"`;
}

/** `schema.name` as typed for PostgreSQL; without a dot there is no schema */
function pgName(name: string): { schema?: string; name: string } {
  const dot = name.indexOf('.');
  return dot > 0 ? { schema: name.slice(0, dot), name: name.slice(dot + 1) } : { name };
}

/** A PostgreSQL trigger has no schema of its own: `schema.name` as the sidebar shows it is its table's */
function triggerName(dialect: DatabaseDialect, def: TriggerDefinition): string {
  const name = def.name?.trim() ?? '';
  if (dialect !== 'postgres') return name;
  const prefix = `${pgName(def.tableName?.trim() ?? '').schema ?? 'public'}.`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/**
 * Formats a possibly qualified object name. PostgreSQL has no `database.name`: its qualifier is a
 * schema, typed as part of the name.
 */
function formatQualifiedName(
  name: string,
  dialect: DatabaseDialect,
  database?: string
): string {
  const cleanName = name.trim();
  if (dialect === 'postgres') {
    const parts = pgName(cleanName);
    return parts.schema ? `${quoteIdent(parts.schema, dialect)}.${quoteIdent(parts.name, dialect)}` : quoteIdent(parts.name, dialect);
  }
  const cleanDb = database?.trim();
  if (cleanDb) {
    return `${quoteIdent(cleanDb, dialect)}.${quoteIdent(cleanName, dialect)}`;
  }
  return quoteIdent(cleanName, dialect);
}

/**
 * Formats a JS argument value into a SQL literal for routine execution.
 */
function formatSqlArg(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : 'NULL';
  }
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  if (typeof val === 'bigint') return val.toString();
  if (typeof val === 'object') {
    const json = JSON.stringify(val);
    return `'${json.replace(/'/g, "''")}'`;
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

/**
 * Pure helper that validates and compiles enabled AggregationStage[] up to an optional stage index
 * into a MongoDB aggregation pipeline array.
 */
export function buildAggregationPipeline(
  stages: AggregationStage[],
  upToStageIndex?: number
): Record<string, any>[] {
  if (!Array.isArray(stages)) {
    throw new Error('Aggregation stages must be an array');
  }

  const sliced =
    typeof upToStageIndex === 'number' && upToStageIndex >= 0
      ? stages.slice(0, upToStageIndex + 1)
      : stages;

  const pipeline: Record<string, any>[] = [];

  for (let i = 0; i < sliced.length; i++) {
    const stage = sliced[i];
    if (stage.enabled === false) {
      continue;
    }

    if (!SUPPORTED_AGGREGATION_OPERATORS.has(stage.operator)) {
      throw new Error(`Unsupported aggregation stage operator: ${String(stage.operator)}`);
    }

    const rawExpr = (stage.expressionJson ?? '').trim();
    if (!rawExpr) {
      throw new Error(`Stage ${i + 1} (${stage.operator}) has an empty expression`);
    }

    if (stage.operator === '$limit') {
      let limitVal: number;
      try {
        const parsed = JSON.parse(rawExpr);
        limitVal = typeof parsed === 'number' ? parsed : Number(parsed);
      } catch {
        limitVal = Number(rawExpr);
      }
      if (!Number.isFinite(limitVal) || !Number.isInteger(limitVal) || limitVal <= 0) {
        throw new Error(`Stage ${i + 1} ($limit) must be a positive integer`);
      }
      pipeline.push({ $limit: limitVal });
      continue;
    }

    let parsedExpr: any;
    try {
      parsedExpr = JSON.parse(rawExpr);
    } catch (err: any) {
      throw new Error(
        `Stage ${i + 1} (${stage.operator}) contains invalid JSON: ${err?.message || String(err)}`
      );
    }

    if (parsedExpr === null || typeof parsedExpr !== 'object' || Array.isArray(parsedExpr)) {
      throw new Error(`Stage ${i + 1} (${stage.operator}) expression must be a JSON object`);
    }

    pipeline.push({ [stage.operator]: parsedExpr });
  }

  return pipeline;
}

export class ServerObjectsService {
  private readonly connectionManager: ConnectionManager;
  private readonly historyLogger: HistoryLogger;

  constructor(connectionManager?: ConnectionManager, historyLogger?: HistoryLogger) {
    this.connectionManager = connectionManager || ConnectionManager.getInstance();
    this.historyLogger = historyLogger || HistoryLogger.getInstance();
  }

  // ============================================================================
  // Definitions of existing objects
  // ============================================================================

  public async getObjectDefinitions(
    sessionId: string,
    kind: ObjectDefinitionKind,
    name: string,
    database?: string
  ): Promise<ObjectDefinitionResult> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) return { success: false, definitions: [], error: `Session not found: ${sessionId}` };
    try {
      const definitions = await readDefinitions(session, kind, name, database);
      if (!definitions.length || definitions.some((d) => !d.ddl)) {
        return { success: false, definitions: [], error: `The code of ${kind} "${name}" could not be read` };
      }
      return { success: true, definitions };
    } catch (err: any) {
      return { success: false, definitions: [], error: err?.message || String(err) };
    }
  }

  public async saveObjectDefinition(
    sessionId: string,
    definition: ObjectDefinition,
    sql: string,
    confirmed = false
  ): Promise<SaveDefinitionResult> {
    const session = this.connectionManager.getSessionFor(sessionId, definition.database);
    if (!session) {
      return { success: false, sqlExecuted: '', executionTimeMs: 0, error: `Session not found: ${sessionId}` };
    }
    const dialect = session.profile.dialect;
    const sessionName = session.profile.name || session.profileId;
    const start = performance.now();
    const elapsed = () => Math.max(1, Math.round(performance.now() - start));
    let ran = false;
    try {
      // what gets dropped and restored is what the server has now, not the copy the window holds
      const kind = definition.type === 'procedure' || definition.type === 'function' ? 'routine' : definition.type;
      const listName =
        dialect === 'postgres' && definition.schema !== 'public'
          ? `${definition.schema}.${definition.name}`
          : definition.name;
      const current = (await readDefinitions(session, kind, listName, definition.database)).find(
        (d) => d.type === definition.type && d.table === definition.table && d.identity === definition.identity
      );
      if (!current) throw new Error(`The ${definition.type} "${definition.name}" no longer exists`);
      assertCreates(sql, current, dialect);
      if (dialect === 'mysql' && current.type !== 'view' && !confirmed) {
        const warnings: string[] = [];
        // the original's definer matters too: it is what a failed save has to put back
        const definer = (await foreignDefiner(session, sql)) ?? (await foreignDefiner(session, current.ddl));
        if (definer) {
          warnings.push(
            `This ${current.type} involves the definer ${definer}, not your account. Replacing it drops it first; if your account may not create it with that definer, it cannot be put back.`
          );
        }
        if (current.type !== 'trigger' && !(await routineGrants(session, current))) {
          warnings.push(
            `Your account cannot read who was granted rights on this ${current.type}. Replacing it removes those grants.`
          );
        }
        if (warnings.length) {
          return { success: false, sqlExecuted: '', executionTimeMs: 0, confirmNeeded: warnings.join(' ') };
        }
      }
      ran = true;
      await replaceDefinition(session, current, sql);
      const executionTimeMs = elapsed();
      await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, sql).catch(() => {});
      return { success: true, sqlExecuted: sql, executionTimeMs };
    } catch (err: any) {
      const executionTimeMs = elapsed();
      if (ran) await this.historyLogger.logError(sessionName, dialect, executionTimeMs, sql, err).catch(() => {});
      return { success: false, sqlExecuted: ran ? sql : '', executionTimeMs, error: err?.message || String(err) };
    }
  }

  /** "Or replace" from a New form: an existing object is replaced the way an edited one is saved */
  private async createOrReplace(
    session: ActiveSession,
    kind: ObjectDefinitionKind,
    listName: string,
    database: string | undefined,
    match: (definition: ObjectDefinition) => boolean,
    createSql: string
  ): Promise<void> {
    const current = (await readDefinitions(session, kind, listName, database)).find(match);
    if (!current) {
      await session.adapter.query(createSql);
      return;
    }
    if (
      session.profile.dialect === 'mysql' &&
      ((await foreignDefiner(session, current.ddl)) ||
        (current.type !== 'trigger' && !(await routineGrants(session, current))))
    ) {
      throw new Error(
        `Nothing was changed: replacing this ${current.type} may lose its definer or grants. Open it from the sidebar (Edit Definition), which asks first.`
      );
    }
    await replaceDefinition(session, current, createSql);
  }

  // ============================================================================
  // Views
  // ============================================================================

  public async generateViewDDL(
    dialect: DatabaseDialect,
    def: ViewDefinition
  ): Promise<ServerObjectDDLResult> {
    if (dialect === 'mongodb') {
      return { success: false, sql: '', error: 'SQL Views are not supported for MongoDB' };
    }
    const name = def.name?.trim();
    const selectSql = def.selectSql?.trim().replace(/;+\s*$/, '');
    if (!name) {
      return { success: false, sql: '', error: 'View name is required' };
    }
    if (!selectSql) {
      return { success: false, sql: '', error: 'View SELECT SQL is required' };
    }

    const viewRef = formatQualifiedName(name, dialect, def.database);

    if (dialect === 'sqlite') {
      // SQLite does not support CREATE OR REPLACE VIEW
      const createStmt = `CREATE VIEW ${viewRef} AS\n${selectSql};`;
      const sql = def.orReplace ? `DROP VIEW IF EXISTS ${viewRef};\n${createStmt}` : createStmt;
      return { success: true, sql };
    }

    const replaceClause = def.orReplace ? 'OR REPLACE ' : '';
    const checkClause =
      def.checkOption && def.checkOption !== 'NONE'
        ? `\nWITH ${def.checkOption} CHECK OPTION`
        : '';

    const sql = `CREATE ${replaceClause}VIEW ${viewRef} AS\n${selectSql}${checkClause};`;
    return { success: true, sql };
  }

  public async applyView(
    sessionId: string,
    def: ViewDefinition
  ): Promise<ServerObjectApplyResult> {
    const session = this.connectionManager.getSessionFor(sessionId, def.database);
    if (!session) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: `Session not found: ${sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    const ddl = await this.generateViewDDL(dialect, def);
    if (!ddl.success) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: ddl.error,
      };
    }

    const start = performance.now();
    const sessionName = session.profile.name || session.profileId;

    try {
      // SQLite has no OR REPLACE: the savepoint path keeps the old view and its INSTEAD OF triggers
      if (dialect === 'sqlite' && def.orReplace) {
        const create = await this.generateViewDDL(dialect, { ...def, orReplace: false });
        await this.createOrReplace(session, 'view', def.name.trim(), def.database || 'main', () => true, create.sql);
      } else {
        await session.adapter.query(ddl.sql);
      }

      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, ddl.sql).catch(() => {});
      return {
        success: true,
        sqlExecuted: ddl.sql,
        executionTimeMs,
      };
    } catch (err: any) {
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logError(sessionName, dialect, executionTimeMs, ddl.sql, err).catch(() => {});
      return {
        success: false,
        sqlExecuted: ddl.sql,
        executionTimeMs,
        error: err?.message || String(err),
      };
    }
  }

  public async dropObject(
    sessionId: string,
    objectType: ServerObjectType,
    name: string,
    database?: string
  ): Promise<ServerObjectApplyResult> {
    const session = this.connectionManager.getSessionFor(sessionId, database);
    if (!session) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: `Session not found: ${sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    if (dialect === 'mongodb') {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: `DROP ${objectType.toUpperCase()} is not supported for MongoDB`,
      };
    }

    const cleanName = name?.trim();
    if (!cleanName) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: 'Object name is required',
      };
    }

    if (dialect === 'sqlite' && (objectType === 'procedure' || objectType === 'function' || objectType === 'event')) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: `SQLite does not support ${objectType}s`,
      };
    }

    const keywordMap: Record<ServerObjectType, string> = {
      view: 'VIEW',
      procedure: 'PROCEDURE',
      function: 'FUNCTION',
      trigger: 'TRIGGER',
      event: 'EVENT',
    };

    const ref = formatQualifiedName(cleanName, dialect, database);
    const sql = `DROP ${keywordMap[objectType]} IF EXISTS ${ref};`;

    const start = performance.now();
    const sessionName = session.profile.name || session.profileId;

    try {
      await session.adapter.query(sql);
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, sql).catch(() => {});
      return { success: true, sqlExecuted: sql, executionTimeMs };
    } catch (err: any) {
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logError(sessionName, dialect, executionTimeMs, sql, err).catch(() => {});
      return {
        success: false,
        sqlExecuted: sql,
        executionTimeMs,
        error: err?.message || String(err),
      };
    }
  }

  // ============================================================================
  // Stored Procedures & Functions
  // ============================================================================

  public async generateRoutineDDL(
    dialect: DatabaseDialect,
    def: RoutineDefinition
  ): Promise<ServerObjectDDLResult> {
    if (dialect === 'sqlite' || dialect === 'mongodb') {
      return {
        success: false,
        sql: '',
        error: `${dialect.toUpperCase()} does not support stored procedures or functions`,
      };
    }

    const name = def.name?.trim();
    const bodySql = def.bodySql?.trim();
    if (!name) {
      return { success: false, sql: '', error: 'Routine name is required' };
    }
    if (!bodySql) {
      return { success: false, sql: '', error: 'Routine body SQL is required' };
    }
    if (def.kind === 'function' && !def.returnType?.trim()) {
      return { success: false, sql: '', error: 'Return type is required for functions' };
    }

    const ref = formatQualifiedName(name, dialect, def.database);
    const paramsStr = (def.parameters || [])
      .map((p) => {
        // MySQL functions take no parameter mode
        const mode = dialect === 'mysql' && def.kind === 'function' ? '' : `${p.mode || 'IN'} `;
        return `${mode}${quoteIdent(p.name.trim(), dialect)} ${p.type.trim()}`;
      })
      .join(', ');

    if (dialect === 'mysql') {
      const kindUpper = def.kind === 'function' ? 'FUNCTION' : 'PROCEDURE';
      const lines: string[] = [];
      if (def.orReplace) {
        lines.push(`DROP ${kindUpper} IF EXISTS ${ref};`);
      }
      lines.push(`CREATE DEFINER=CURRENT_USER ${kindUpper} ${ref}(${paramsStr})`);
      if (def.kind === 'function') {
        lines.push(`RETURNS ${def.returnType!.trim()}`);
      }
      if (def.deterministic) {
        lines.push('DETERMINISTIC');
      }
      if (def.security) {
        lines.push(`SQL SECURITY ${def.security}`);
      }
      const normalizedBody = /^BEGIN\b/i.test(bodySql)
        ? bodySql
        : `BEGIN\n  ${bodySql.endsWith(';') ? bodySql : `${bodySql};`}\nEND`;
      lines.push(normalizedBody);
      return { success: true, sql: lines.join('\n') };
    }

    // PostgreSQL
    const kindUpper = def.kind === 'function' ? 'FUNCTION' : 'PROCEDURE';
    const replaceClause = def.orReplace ? 'OR REPLACE ' : '';
    const lines: string[] = [`CREATE ${replaceClause}${kindUpper} ${ref}(${paramsStr})`];
    if (def.kind === 'function') {
      lines.push(`RETURNS ${def.returnType!.trim()}`);
    }
    lines.push('LANGUAGE plpgsql');
    if (def.security) {
      lines.push(`SECURITY ${def.security}`);
    }
    const normalizedBody = /^BEGIN\b/i.test(bodySql)
      ? bodySql
      : `BEGIN\n  ${bodySql.endsWith(';') ? bodySql : `${bodySql};`}\nEND;`;
    lines.push(`AS $$\n${normalizedBody}\n$$;`);

    return { success: true, sql: lines.join('\n') };
  }

  public async applyRoutine(
    sessionId: string,
    def: RoutineDefinition
  ): Promise<ServerObjectApplyResult> {
    const session = this.connectionManager.getSessionFor(sessionId, def.database);
    if (!session) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: `Session not found: ${sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    const ddl = await this.generateRoutineDDL(dialect, def);
    if (!ddl.success) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: ddl.error,
      };
    }

    const start = performance.now();
    const sessionName = session.profile.name || session.profileId;

    try {
      // MySQL has no OR REPLACE: its preview is DROP plus CREATE, which cannot be sent as one statement
      if (dialect === 'mysql' && def.orReplace) {
        const create = await this.generateRoutineDDL(dialect, { ...def, orReplace: false });
        await this.createOrReplace(session, 'routine', def.name.trim(), def.database, (d) => d.type === def.kind, create.sql);
      } else {
        await session.adapter.query(ddl.sql);
      }
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, ddl.sql).catch(() => {});
      return { success: true, sqlExecuted: ddl.sql, executionTimeMs };
    } catch (err: any) {
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logError(sessionName, dialect, executionTimeMs, ddl.sql, err).catch(() => {});
      return {
        success: false,
        sqlExecuted: ddl.sql,
        executionTimeMs,
        error: err?.message || String(err),
      };
    }
  }

  public async executeRoutine(
    options: RoutineExecuteOptions
  ): Promise<RoutineExecuteResult> {
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    if (!session) {
      return {
        success: false,
        sqlExecuted: '',
        rows: [],
        executionTimeMs: 0,
        error: `Session not found: ${options.sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    if (dialect === 'sqlite' || dialect === 'mongodb') {
      return {
        success: false,
        sqlExecuted: '',
        rows: [],
        executionTimeMs: 0,
        error: `${dialect.toUpperCase()} does not support executing stored routines`,
      };
    }

    const name = options.name?.trim();
    if (!name) {
      return {
        success: false,
        sqlExecuted: '',
        rows: [],
        executionTimeMs: 0,
        error: 'Routine name is required',
      };
    }

    const ref = formatQualifiedName(name, dialect, options.database);
    const argsStr = (options.args || []).map(formatSqlArg).join(', ');
    const sql =
      options.kind === 'procedure'
        ? `CALL ${ref}(${argsStr});`
        : `SELECT ${ref}(${argsStr}) AS result;`;

    const start = performance.now();
    const sessionName = session.profile.name || session.profileId;

    try {
      const res = await session.adapter.query(sql);
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, sql).catch(() => {});
      return {
        success: true,
        sqlExecuted: sql,
        rows: res.rows || [],
        executionTimeMs,
      };
    } catch (err: any) {
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logError(sessionName, dialect, executionTimeMs, sql, err).catch(() => {});
      return {
        success: false,
        sqlExecuted: sql,
        rows: [],
        executionTimeMs,
        error: err?.message || String(err),
      };
    }
  }

  // ============================================================================
  // Triggers
  // ============================================================================

  public async generateTriggerDDL(
    dialect: DatabaseDialect,
    def: TriggerDefinition
  ): Promise<ServerObjectDDLResult> {
    if (dialect === 'mongodb') {
      return { success: false, sql: '', error: 'SQL Triggers are not supported for MongoDB' };
    }

    const name = triggerName(dialect, def);
    const tableName = def.tableName?.trim();
    const bodySql = def.bodySql?.trim();
    if (!name) {
      return { success: false, sql: '', error: 'Trigger name is required' };
    }
    if (!tableName) {
      return { success: false, sql: '', error: 'Target table name is required' };
    }
    if (!bodySql) {
      return { success: false, sql: '', error: 'Trigger body SQL is required' };
    }

    const triggerRef = formatQualifiedName(name, dialect, def.database);
    const tableRef = formatQualifiedName(tableName, dialect, def.database);

    const drop = def.orReplace
      ? `DROP TRIGGER IF EXISTS ${dialect === 'postgres' ? `${quoteIdent(name, dialect)} ON ${tableRef}` : triggerRef};\n`
      : '';

    if (dialect === 'postgres') {
      // Postgres triggers invoke a trigger function via EXECUTE FUNCTION
      const execClause = /^EXECUTE\s+(FUNCTION|PROCEDURE)\b/i.test(bodySql)
        ? bodySql.replace(/;+\s*$/, '')
        : `EXECUTE FUNCTION ${bodySql.replace(/;+\s*$/, '').replace(/\(\)$/, '')}()`;
      const sql = `CREATE TRIGGER ${quoteIdent(name, dialect)}\n${def.timing} ${def.event} ON ${tableRef}\nFOR EACH ROW\n${execClause};`;
      return { success: true, sql: drop + sql };
    }

    // MySQL & SQLite
    const normalizedBody = /^BEGIN\b/i.test(bodySql)
      ? bodySql
      : `BEGIN\n  ${bodySql.endsWith(';') ? bodySql : `${bodySql};`}\nEND;`;
    const sql = `CREATE TRIGGER ${triggerRef}\n${def.timing} ${def.event} ON ${tableRef}\nFOR EACH ROW\n${normalizedBody}`;
    return { success: true, sql: drop + sql };
  }

  public async applyTrigger(
    sessionId: string,
    def: TriggerDefinition
  ): Promise<ServerObjectApplyResult> {
    const session = this.connectionManager.getSessionFor(sessionId, def.database);
    if (!session) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: `Session not found: ${sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    const ddl = await this.generateTriggerDDL(dialect, def);
    if (!ddl.success) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: ddl.error,
      };
    }

    const start = performance.now();
    const sessionName = session.profile.name || session.profileId;

    try {
      if (def.orReplace) {
        const table = pgName(def.tableName.trim());
        const schema = dialect === 'postgres' ? table.schema ?? 'public' : undefined;
        const name = triggerName(dialect, def);
        const listName = schema && schema !== 'public' ? `${schema}.${name}` : name;
        // MySQL and SQLite trigger names are unique per database: the same name may sit on another table
        const sameTable = (d: ObjectDefinition) => {
          if (dialect === 'postgres') return d.table === table.name;
          const fold = (value: string) => (dialect === 'sqlite' ? value.toLowerCase() : value);
          if (fold(d.table ?? '') !== fold(def.tableName.trim())) {
            throw new Error(`Nothing was changed: trigger "${name}" already exists on table "${d.table}"`);
          }
          return true;
        };
        const create = await this.generateTriggerDDL(dialect, { ...def, orReplace: false });
        await this.createOrReplace(session, 'trigger', listName, def.database, sameTable, create.sql);
      } else {
        await session.adapter.query(ddl.sql);
      }
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, ddl.sql).catch(() => {});
      return { success: true, sqlExecuted: ddl.sql, executionTimeMs };
    } catch (err: any) {
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logError(sessionName, dialect, executionTimeMs, ddl.sql, err).catch(() => {});
      return {
        success: false,
        sqlExecuted: ddl.sql,
        executionTimeMs,
        error: err?.message || String(err),
      };
    }
  }

  // ============================================================================
  // MySQL Scheduled Events
  // ============================================================================

  public async generateEventDDL(
    dialect: DatabaseDialect,
    def: EventDefinition
  ): Promise<ServerObjectDDLResult> {
    if (dialect !== 'mysql') {
      return {
        success: false,
        sql: '',
        error: 'Scheduled Events are only supported for MySQL',
      };
    }

    const name = def.name?.trim();
    const scheduleValue = def.scheduleValue?.trim();
    const bodySql = def.bodySql?.trim();
    if (!name) {
      return { success: false, sql: '', error: 'Event name is required' };
    }
    if (!scheduleValue) {
      return { success: false, sql: '', error: 'Schedule value is required' };
    }
    if (!bodySql) {
      return { success: false, sql: '', error: 'Event body SQL is required' };
    }

    const eventRef = formatQualifiedName(name, dialect, def.database);
    const scheduleExpr =
      def.scheduleType === 'AT' && !/^['"]/.test(scheduleValue) && !/CURRENT_TIMESTAMP/i.test(scheduleValue)
        ? `'${scheduleValue.replace(/'/g, "''")}'`
        : scheduleValue;

    const lines: string[] = [
      `CREATE EVENT ${eventRef}`,
      `ON SCHEDULE ${def.scheduleType} ${scheduleExpr}`,
    ];
    if (def.preserve) {
      lines.push('ON COMPLETION PRESERVE');
    }
    lines.push(def.status === 'DISABLE' ? 'DISABLE' : 'ENABLE');

    const normalizedBody = /^BEGIN\b/i.test(bodySql)
      ? bodySql
      : `BEGIN\n  ${bodySql.endsWith(';') ? bodySql : `${bodySql};`}\nEND`;
    lines.push(`DO\n${normalizedBody}`);

    return { success: true, sql: lines.join('\n') };
  }

  public async applyEvent(
    sessionId: string,
    def: EventDefinition
  ): Promise<ServerObjectApplyResult> {
    const session = this.connectionManager.getSessionFor(sessionId, def.database);
    if (!session) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: `Session not found: ${sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    const ddl = await this.generateEventDDL(dialect, def);
    if (!ddl.success) {
      return {
        success: false,
        sqlExecuted: '',
        executionTimeMs: 0,
        error: ddl.error,
      };
    }

    const start = performance.now();
    const sessionName = session.profile.name || session.profileId;

    try {
      await session.adapter.query(ddl.sql);
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, ddl.sql).catch(() => {});
      return { success: true, sqlExecuted: ddl.sql, executionTimeMs };
    } catch (err: any) {
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logError(sessionName, dialect, executionTimeMs, ddl.sql, err).catch(() => {});
      return {
        success: false,
        sqlExecuted: ddl.sql,
        executionTimeMs,
        error: err?.message || String(err),
      };
    }
  }

  // ============================================================================
  // MongoDB Aggregation Pipeline
  // ============================================================================

  public async runAggregation(
    options: AggregationRunOptions
  ): Promise<AggregationRunResult> {
    const session = this.connectionManager.getSessionFor(options.sessionId, options.database);
    if (!session) {
      return {
        success: false,
        pipeline: [],
        rows: [],
        stageCount: 0,
        executionTimeMs: 0,
        error: `Session not found: ${options.sessionId}`,
      };
    }

    const dialect = session.profile.dialect;
    if (dialect !== 'mongodb') {
      return {
        success: false,
        pipeline: [],
        rows: [],
        stageCount: 0,
        executionTimeMs: 0,
        error: `Aggregation pipeline is only supported for MongoDB (current dialect: ${dialect})`,
      };
    }

    const collectionName = options.collection?.trim();
    if (!collectionName) {
      return {
        success: false,
        pipeline: [],
        rows: [],
        stageCount: 0,
        executionTimeMs: 0,
        error: 'Collection name is required',
      };
    }

    let pipeline: Record<string, any>[];
    try {
      pipeline = buildAggregationPipeline(options.stages, options.upToStageIndex);
    } catch (err: any) {
      return {
        success: false,
        pipeline: [],
        rows: [],
        stageCount: 0,
        executionTimeMs: 0,
        error: err?.message || String(err),
      };
    }

    // Apply fallback $limit cap if requested and no explicit $limit stage is already at the end
    const hasExplicitLimit = pipeline.some((stage) => '$limit' in stage);
    if (options.limit && options.limit > 0 && !hasExplicitLimit) {
      pipeline.push({ $limit: options.limit });
    }

    const start = performance.now();
    const sessionName = session.profile.name || session.profileId;
    const cmdText = `db.${collectionName}.aggregate(${JSON.stringify(pipeline)})`;

    try {
      const adapterAny = session.adapter as any;
      let rows: Record<string, any>[] = [];

      const targetDb =
        options.database && adapterAny.client?.db
          ? adapterAny.client.db(options.database)
          : adapterAny.db;

      if (targetDb && typeof targetDb.collection === 'function') {
        rows = await targetDb.collection(collectionName).aggregate(pipeline).toArray();
      } else {
        const res = await session.adapter.query(
          JSON.stringify({ aggregate: collectionName, pipeline, cursor: {} })
        );
        rows = res.rows || [];
        if (rows.length === 1 && rows[0]?.cursor?.firstBatch && Array.isArray(rows[0].cursor.firstBatch)) {
          rows = rows[0].cursor.firstBatch;
        }
      }

      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logSuccess(sessionName, dialect, executionTimeMs, cmdText).catch(() => {});

      return {
        success: true,
        pipeline,
        rows,
        stageCount: pipeline.length,
        executionTimeMs,
      };
    } catch (err: any) {
      const executionTimeMs = Math.max(1, Math.round(performance.now() - start));
      await this.historyLogger.logError(sessionName, dialect, executionTimeMs, cmdText, err).catch(() => {});
      return {
        success: false,
        pipeline,
        rows: [],
        stageCount: pipeline.length,
        executionTimeMs,
        error: err?.message || String(err),
      };
    }
  }
}
