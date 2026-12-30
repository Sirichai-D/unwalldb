/**
 * Typed Contract for unwalldb Desktop Application Preload Bridge
 */

import type { ConnectionApi, OpenTransactions } from './connection';
import type { DatabaseApi } from './database';
import type { TableApi } from './table';
import type { MongoDocumentApi } from './mongo-document';
import type { DesignerApi } from './designer';
import type { QuickOpsApi } from './quick-ops';
import type { QueryApi, ExportApi } from './query';
import type { DumpTransferApi } from './dump-transfer';
import type { ServerObjectsApi } from './server-objects';
import type { WizardsApi } from './import-export-wizard';
import type { Phase6Api } from './phase6';
import type { AiApi } from './ai';

export type ThemeMode = 'dark' | 'light' | 'system';

export interface WindowApi {
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  unmaximize: () => Promise<void>;
  close: () => Promise<void>;
  /** Tells the main process whether closing the window would lose anything; null when nobody is left to ask */
  setUnsaved: (unsaved: boolean | null) => Promise<void>;
  /** Closes the window after the user answered the unsaved-changes prompt */
  confirmClose: () => Promise<void>;
  /** `open`: the transactions closing would roll back; left out when no session is open */
  onCloseRequest: (callback: (open?: OpenTransactions) => void) => () => void;
  isMaximized: () => Promise<boolean>;
  onMaximizeChange: (callback: (isMaximized: boolean) => void) => () => void;
}

export interface ThemeApi {
  getTheme: () => Promise<ThemeMode>;
  setTheme: (theme: ThemeMode) => Promise<void>;
  onSystemThemeChange: (callback: (isDark: boolean) => void) => () => void;
}

export interface RuntimeInfo {
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  osVersion: string;
  arch: string;
}

export type UpdateCheckResult =
  | { status: 'update-available'; currentVersion: string; latestVersion: string; releaseUrl: string }
  | { status: 'up-to-date'; currentVersion: string; latestVersion: string }
  | { status: 'error'; message: string };

export interface AppApi {
  getVersion: () => Promise<string>;
  getPlatform: () => Promise<string>;
  checkForUpdates: () => Promise<UpdateCheckResult>;
  /** Opens the browser; anything outside this project's releases is ignored */
  openReleasePage: (url: string) => Promise<void>;
  runtime: RuntimeInfo;
}

export interface FilePickerFilter {
  name: string;
  extensions: string[];
}

export interface PickOpenFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: FilePickerFilter[];
}

export interface PickSaveFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: FilePickerFilter[];
}

export interface PickDirectoryOptions {
  title?: string;
  defaultPath?: string;
}

export interface PickPathResult {
  canceled: boolean;
  filePath?: string;
  directoryPath?: string;
  error?: string;
}

export interface RevealFileResult {
  success: boolean;
  error?: string;
}

export interface DialogApi {
  pickOpenFile: (options?: PickOpenFileOptions) => Promise<PickPathResult>;
  pickSaveFile: (options?: PickSaveFileOptions) => Promise<PickPathResult>;
  pickDirectory: (options?: PickDirectoryOptions) => Promise<PickPathResult>;
  revealFile: (filePath: string) => Promise<RevealFileResult>;
}

export interface JobProgressEvent {
  jobId: string;
  kind: 'exec-sql' | 'export' | 'import' | 'sync';
  percent: number;
  processed: number;
  total?: number;
  message?: string;
}

export interface UnwalldbApi {
  window: WindowApi;
  theme: ThemeApi;
  app: AppApi;
  dialog: DialogApi;
  connection: ConnectionApi;
  database: DatabaseApi;
  table: TableApi;
  mongoDocuments: MongoDocumentApi;
  designer: DesignerApi;
  quickOps: QuickOpsApi;
  query: QueryApi;
  export: ExportApi;
  dumpTransfer: DumpTransferApi;
  objects: ServerObjectsApi;
  wizards: WizardsApi;
  phase6: Phase6Api;
  ai: AiApi;
  onJobProgress?: (callback: (event: JobProgressEvent) => void) => () => void;
}

declare global {
  interface Window {
    unwalldbApi: UnwalldbApi;
  }
}
