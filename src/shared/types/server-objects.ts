/**
 * Server Objects (Views, Routines, Triggers, Events) & MongoDB Aggregation Pipeline Types
 */
import type { DatabaseDialect } from './connection';

export type ServerObjectType = 'view' | 'procedure' | 'function' | 'trigger' | 'event';

export interface ViewDefinition {
  name: string;
  database?: string;
  selectSql: string;
  orReplace?: boolean;
  checkOption?: 'NONE' | 'CASCADED' | 'LOCAL';
}

export interface RoutineParam {
  mode: 'IN' | 'OUT' | 'INOUT';
  name: string;
  type: string;
}

export interface RoutineDefinition {
  kind: 'procedure' | 'function';
  name: string;
  database?: string;
  parameters: RoutineParam[];
  returnType?: string;
  bodySql: string;
  deterministic?: boolean;
  security?: 'DEFINER' | 'INVOKER';
  orReplace?: boolean;
}

export interface TriggerDefinition {
  name: string;
  tableName: string;
  database?: string;
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  event: 'INSERT' | 'UPDATE' | 'DELETE';
  bodySql: string;
  orReplace?: boolean;
}

export interface EventDefinition {
  name: string;
  database?: string;
  scheduleType: 'AT' | 'EVERY';
  scheduleValue: string;
  status?: 'ENABLE' | 'DISABLE';
  preserve?: boolean;
  bodySql: string;
}

export type AggregationStageOperator =
  | '$match'
  | '$group'
  | '$project'
  | '$sort'
  | '$limit'
  | '$lookup';

export interface AggregationStage {
  id: string;
  operator: AggregationStageOperator;
  expressionJson: string;
  enabled?: boolean;
}

export interface AggregationRunOptions {
  sessionId: string;
  database?: string;
  collection: string;
  stages: AggregationStage[];
  upToStageIndex?: number;
  limit?: number;
}

export interface AggregationRunResult {
  success: boolean;
  pipeline: Record<string, unknown>[];
  rows: Record<string, unknown>[];
  stageCount: number;
  executionTimeMs: number;
  error?: string;
}

export interface ServerObjectDDLResult {
  success: boolean;
  sql: string;
  error?: string;
}

export interface ServerObjectApplyResult {
  success: boolean;
  sqlExecuted: string;
  executionTimeMs: number;
  error?: string;
}

export type ObjectDefinitionKind = 'view' | 'routine' | 'trigger';

/** One existing object and its CREATE statement */
export interface ObjectDefinition {
  type: 'view' | 'procedure' | 'function' | 'trigger';
  name: string;
  database?: string;
  schema?: string;
  /** Table of a trigger */
  table?: string;
  /** Argument types, which tell PostgreSQL overloads apart */
  identity?: string;
  sqlMode?: string;
  ddl: string;
}

export interface ObjectDefinitionResult {
  success: boolean;
  definitions: ObjectDefinition[];
  error?: string;
}

export interface SaveDefinitionResult extends ServerObjectApplyResult {
  /** Set instead of saving: what replacing the object may lose, to be confirmed */
  confirmNeeded?: string;
}

export interface RoutineExecuteOptions {
  sessionId: string;
  database?: string;
  kind: 'procedure' | 'function';
  name: string;
  args: unknown[];
}

export interface RoutineExecuteResult {
  success: boolean;
  sqlExecuted: string;
  rows: Record<string, unknown>[];
  executionTimeMs: number;
  error?: string;
}

export interface ServerObjectsApi {
  getObjectDefinitions: (
    sessionId: string,
    kind: ObjectDefinitionKind,
    name: string,
    database?: string
  ) => Promise<ObjectDefinitionResult>;
  saveObjectDefinition: (
    sessionId: string,
    definition: ObjectDefinition,
    sql: string,
    confirmed?: boolean
  ) => Promise<SaveDefinitionResult>;
  generateViewDDL: (dialect: DatabaseDialect, def: ViewDefinition) => Promise<ServerObjectDDLResult>;
  applyView: (sessionId: string, def: ViewDefinition) => Promise<ServerObjectApplyResult>;
  dropObject: (
    sessionId: string,
    objectType: ServerObjectType,
    name: string,
    database?: string
  ) => Promise<ServerObjectApplyResult>;
  generateRoutineDDL: (
    dialect: DatabaseDialect,
    def: RoutineDefinition
  ) => Promise<ServerObjectDDLResult>;
  applyRoutine: (sessionId: string, def: RoutineDefinition) => Promise<ServerObjectApplyResult>;
  executeRoutine: (options: RoutineExecuteOptions) => Promise<RoutineExecuteResult>;
  generateTriggerDDL: (
    dialect: DatabaseDialect,
    def: TriggerDefinition
  ) => Promise<ServerObjectDDLResult>;
  applyTrigger: (sessionId: string, def: TriggerDefinition) => Promise<ServerObjectApplyResult>;
  generateEventDDL: (dialect: DatabaseDialect, def: EventDefinition) => Promise<ServerObjectDDLResult>;
  applyEvent: (sessionId: string, def: EventDefinition) => Promise<ServerObjectApplyResult>;
  runAggregation: (options: AggregationRunOptions) => Promise<AggregationRunResult>;
}
