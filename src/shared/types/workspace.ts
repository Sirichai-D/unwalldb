/**
 * Unwalldb Multi-Tab Workspace & Status Bar Type Definitions
 */

export type TabType = 'query' | 'table' | 'designer' | 'connection' | 'browser' | 'find' | 'er' | 'monitor' | 'history';

export type EnvironmentType = 'dev' | 'staging' | 'prod';

export type DatabaseDialect = 'mysql' | 'postgres' | 'sqlite' | 'mongodb';

export type DatabaseObjectKind =
  | 'table'
  | 'view'
  | 'routine'
  | 'trigger'
  | 'event'
  | 'collection'
  | 'query';

export interface ResolvedTargetContext {
  profileId?: string;
  sessionId?: string;
  connectionName?: string;
  dialect?: DatabaseDialect;
  environment?: EnvironmentType;
  database?: string;
  schema?: string;
  objectKind?: DatabaseObjectKind;
  objectName?: string;
  selectedObjects?: string[];
}

export interface WorkspaceTab {
  id: string;
  title: string;
  type: TabType;
  profileId?: string;
  sessionId?: string;
  connectionId?: string;
  connectionName?: string;
  database?: string;
  environment: EnvironmentType;
  isDirty?: boolean;
  icon?: string;
  pinned?: boolean;
  data?: Record<string, unknown>;
}

export interface OpenTabInput {
  id?: string;
  title: string;
  type: TabType;
  profileId?: string;
  sessionId?: string;
  connectionId?: string;
  connectionName?: string;
  database?: string;
  environment?: EnvironmentType;
  isDirty?: boolean;
  data?: Record<string, unknown>;
}

export interface StatusBarState {
  dialect: DatabaseDialect | null;
  connectionName: string | null;
  environment: EnvironmentType;
  rowCount: number;
  totalRowCount?: number;
  /** More rows exist than totalRowCount; shown as "x/y+". */
  totalIsLowerBound?: boolean;
  selectedRowCount: number;
  latencyMs: number | null;
  statusMessage: string;
  isQueryRunning?: boolean;
  jobProgress?: { label: string; percent: number } | null;
}

export const DEFAULT_STATUS_BAR_STATE: StatusBarState = {
  dialect: null,
  connectionName: null,
  environment: 'dev',
  rowCount: 0,
  totalRowCount: undefined,
  selectedRowCount: 0,
  latencyMs: null,
  statusMessage: 'Ready',
  isQueryRunning: false,
  jobProgress: null,
};
