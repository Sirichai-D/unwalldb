// AI assistant: provider settings shared by main, preload and renderer.
// The API key never crosses to the renderer: summaries carry only hasKey/keyLast4.

export type AiProviderKind = 'local' | 'internal' | 'external';

/** 'off' asks the model not to think first (reasoning_effort "none"), which answers faster */
export type AiThinking = 'default' | 'off';

export type AiSchemaPolicy = 'sql-only' | 'selected-only' | 'referenced-and-selected' | 'all-names-local';

export interface AiProviderSummary {
  id: string;
  name: string;
  kind: AiProviderKind;
  chatUrl: string;
  hasKey: boolean;
  /** Only for keys long enough that four characters reveal little */
  keyLast4?: string;
  builtin?: 'ollama';
  /** The model last saved or made active for this provider */
  model?: string;
  /** Absent means 'default': nothing about thinking is sent */
  thinking?: AiThinking;
  /** It is the provider selected in the settings */
  inUse: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AiProviderInput {
  /** Absent when adding */
  id?: string;
  name: string;
  kind: AiProviderKind;
  chatUrl: string;
  /** Sent only to set or change the key */
  apiKey?: string;
  /** Remove the saved key */
  clearKey?: boolean;
  /** Absent keeps what is saved */
  thinking?: AiThinking;
}

/** Node's fetch gives up waiting for response headers after 300 s, so longer timeouts cannot work */
export const AI_TIMEOUT_MIN_SEC = 10;
export const AI_TIMEOUT_MAX_SEC = 300;
export const AI_TIMEOUT_DEFAULT_SEC = 120;

export interface AiSettings {
  providerId: string | null;
  model: string;
  timeoutSec: number;
  schemaPolicy: AiSchemaPolicy;
  /** Goes up on every change that affects where data is sent: settings saved, or the active provider edited */
  version: number;
  updatedAt?: string;
}

export interface AiConfigSnapshot {
  providers: AiProviderSummary[];
  settings: AiSettings;
  /** A settings file could not be read; nothing is written over it */
  loadError?: string;
}

export type AiSaveSettingsRequest = Pick<AiSettings, 'timeoutSec' | 'schemaPolicy'>;

export interface AiSetActiveRequest {
  providerId: string | null;
  model: string;
}

export type AiSaveResult = { ok: true; config: AiConfigSnapshot } | { ok: false; error: string };

export interface AiFetchModelsResult {
  ok: boolean;
  models: string[];
  error?: string;
}

export interface AiTestConnectionRequest {
  providerId: string;
  model: string;
  timeoutSec: number;
}

export interface AiTestConnectionResult {
  ok: boolean;
  reason?: string;
  seconds: number;
}

// ---- Query assistant (Phase 2) ----

export type AiQueryMode = 'text-to-sql' | 'fix-error' | 'explain-optimize' | 'preflight-review' | 'compact';

/** A finished exchange of the panel, sent back as context. Main masks and caps it again */
export type AiTurn = (
  | { mode: 'text-to-sql'; prompt: string }
  | { mode: 'fix-error'; sql: string; errorMessage: string }
  | { mode: 'explain-optimize'; sql: string }
) & { reply: { sql?: string; explanation?: string; suggestions?: string[] } };

/** The conversation before this request: a summary of older turns, then at most 3 recent turns in full */
export interface AiConversation {
  summary?: string;
  turns: AiTurn[];
}

/** One node of the last EXPLAIN, as the renderer has it; main formats and coarsens it */
export interface AiExplainNode {
  operation: string;
  target?: string;
  isFullScan: boolean;
  rows?: number;
}

interface AiQueryRequestBase {
  /** Made by the renderer; Stop cancels by it */
  requestId: string;
  sessionId: string;
  database?: string;
  /**
   * The settings version the user saw (and acknowledged, for an external provider).
   * Main refuses the request when the settings have changed since.
   */
  settingsVersion: number;
  /** Tables the user attached (at most 10) */
  selectedTables: string[];
  /** The editor text, read only for the tables it names */
  currentSql?: string;
  /** Earlier turns of the panel's conversation (text-to-sql, fix-error, explain-optimize only) */
  history?: AiConversation;
}

/** dialect and environment are not sent: main reads them from the session's profile */
export type AiQueryRequest =
  | (AiQueryRequestBase & { mode: 'text-to-sql'; prompt: string })
  | (AiQueryRequestBase & { mode: 'fix-error'; sql: string; errorMessage: string })
  | (AiQueryRequestBase & { mode: 'explain-optimize'; sql: string; explainNodes?: AiExplainNode[] })
  /** Deep Review from the pre-flight check: the risky SQL, before it runs. Never run by AI */
  | (AiQueryRequestBase & { mode: 'preflight-review'; sql: string })
  /** Folds turns that leave the recent window into the summary; the reply's explanation is the new summary */
  | (AiQueryRequestBase & { mode: 'compact'; previousSummary?: string; turns: AiTurn[] });

export interface AiPayloadPreview {
  providerName: string;
  providerKind: AiProviderKind;
  model: string;
  /** After the prod and external limits */
  effectivePolicy: AiSchemaPolicy;
  /** The tables whose structure is in the prompt */
  attachedTables: string[];
  systemPrompt: string;
  /** Between the system and the user prompt, in order: the summary and the recent turns */
  historyMessages: { role: 'user' | 'assistant'; content: string }[];
  userPrompt: string;
}

export type AiPreviewResult = { ok: true; preview: AiPayloadPreview } | { ok: false; error: string };

export interface AiQueryResponse {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  providerName?: string;
  providerKind?: AiProviderKind;
  model?: string;
  sql?: string;
  explanation?: string;
  suggestions?: string[];
  /** Set by code (not by the AI): the SQL is not proven read-only */
  isWriteOrDestructive?: boolean;
  attachedTables?: string[];
}

export interface AiApi {
  getConfig: () => Promise<AiConfigSnapshot>;
  saveProvider: (input: AiProviderInput) => Promise<AiSaveResult>;
  /**
   * Checks the address and key in the provider form before saving, by asking for the model list.
   * With no apiKey, an edited provider uses its saved key, but only at the same origin.
   */
  checkProvider: (input: AiProviderInput) => Promise<AiFetchModelsResult>;
  deleteProvider: (id: string) => Promise<AiSaveResult>;
  fetchModels: (providerId: string) => Promise<AiFetchModelsResult>;
  testConnection: (request: AiTestConnectionRequest) => Promise<AiTestConnectionResult>;
  /** The timeout and policy; never changes the provider or model in use */
  saveSettings: (settings: AiSaveSettingsRequest) => Promise<AiSaveResult>;
  /** Turns thinking off or back to the model's default for one provider */
  setProviderThinking: (request: { providerId: string; thinking: AiThinking }) => Promise<AiSaveResult>;
  /** Remembers a provider's model; never changes the model in use */
  setProviderModel: (request: { providerId: string; model: string }) => Promise<AiSaveResult>;
  /** Makes a provider and model the ones in use; null turns the assistant off */
  setActive: (request: AiSetActiveRequest) => Promise<AiSaveResult>;
  /** The prompt that ask() would send, without sending it */
  previewPayload: (request: AiQueryRequest) => Promise<AiPreviewResult>;
  /** Never runs the SQL it gets back */
  ask: (request: AiQueryRequest) => Promise<AiQueryResponse>;
  cancelRequest: (requestId: string) => Promise<void>;
}
