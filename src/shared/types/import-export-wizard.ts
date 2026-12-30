/**
 * Import & Export Wizard Types (Phase 5)
 */
import type { DatabaseDialect } from './connection';
import type { TableFilterRule, TableSortRule } from './table';

export type WizardExportFormat = 'csv' | 'txt' | 'xlsx' | 'xls' | 'json' | 'xml' | 'html' | 'sql';
export type WizardImportFormat = 'csv' | 'txt' | 'xlsx' | 'xls' | 'json' | 'xml';
export type ImportMode =
  | 'append'
  | 'update'
  | 'append_update'
  | 'append_no_update'
  | 'delete'
  | 'copy';
export type TimestampFormat =
  | 'NONE'
  | 'YYYYMMDD'
  | 'YYYYMMDDHHNNSS'
  | 'YYYY-MM-DD'
  | 'YYYY-MM-DD-HHNNSS';

export interface ExportTableConfig {
  tableName: string;
  selectedColumns?: string[];
  rows?: Record<string, any>[];
  /** Grid filter: export only the matching rows (read from the database, not only the loaded page) */
  filters?: TableFilterRule[];
  orderBy?: TableSortRule[];
}

export interface ExportWizardOptions {
  sessionId: string;
  database?: string;
  dialect?: DatabaseDialect;
  format: WizardExportFormat;
  tables: ExportTableConfig[];
  outputDir?: string;
  filePath?: string;
  combineIntoSingleFile?: boolean;
  includeHeaders?: boolean;
  delimiter?: string;
  fixedWidth?: boolean;
  fixedWidthPadding?: number;
  jsonStyle?: 'array' | 'records';
  xmlStyle?: 'attributes' | 'tags';
  blankIfZero?: boolean;
  appendMode?: boolean;
  continueOnError?: boolean;
  timestampFormat?: TimestampFormat;
  customLogPath?: string;
  chunkSize?: number;
}

export interface ExportWizardResult {
  success: boolean;
  filesCreated: string[];
  totalRowsExported: number;
  tablesExported: number;
  errors: string[];
  elapsedMs: number;
  /** XLSX/XLS cells cut to Excel's 32,767 character limit */
  truncatedCells?: number;
  cancelled?: boolean;
  error?: string;
}

export interface ImportFieldMapping {
  sourceField: string;
  targetField: string;
  dataType?: string;
  isPrimaryKey?: boolean;
  skip?: boolean;
}

export interface ImportPreviewOptions {
  filePath?: string;
  rawContent?: string | Buffer;
  format: WizardImportFormat;
  /** Excel files: the worksheet to read; the first one when not given */
  sheetName?: string;
  fieldNameRow?: number;
  firstDataRow?: number;
  lastDataRow?: number;
  delimiter?: string;
  fixedWidthLengths?: number[];
  xmlRowTag?: string;
  xmlAttributesAsFields?: boolean;
  emptyStringAsNull?: boolean;
  decimalSymbol?: '.' | ',';
  /** 'auto' (preview only): find the order from values such as 31/12/2024; import gets the resolved order */
  dateOrder?: ImportDateOrder | 'auto';
}

export type ImportDateOrder = 'YMD' | 'DMY' | 'MDY';

export type ImportColumnType = 'INTEGER' | 'REAL' | 'TEXT' | 'DATE' | 'DATETIME';

export interface ImportPreviewResult {
  success: boolean;
  /** Excel files: the worksheets in tab order, and the one that was read */
  sheets?: string[];
  sheet?: string;
  sourceFields: string[];
  inferredColumns: { name: string; type: ImportColumnType }[];
  sampleRows: Record<string, any>[];
  totalRowsDetected: number;
  /** With dateOrder 'auto': the order the sample proves (a day above 12), or null when none does */
  detectedDateOrder?: ImportDateOrder | null;
  /** With dateOrder 'auto': the sample has day/month dates that no value settles, or that disagree */
  dateOrderAmbiguous?: boolean;
  error?: string;
}

export interface ImportWizardOptions extends ImportPreviewOptions {
  sessionId: string;
  database?: string;
  targetTable: string;
  createTargetTable?: boolean;
  mode: ImportMode;
  mappings: ImportFieldMapping[];
  useExtendedInsert?: boolean;
  disableForeignKeyChecks?: boolean;
  continueOnError?: boolean;
  batchSize?: number;
  customLogPath?: string;
}

export interface ImportWizardResult {
  success: boolean;
  processed: number;
  added: number;
  updated: number;
  deleted: number;
  errors: number;
  errorMessages: string[];
  elapsedMs: number;
  cancelled?: boolean;
  error?: string;
}

export interface WizardsApi {
  exportData: (options: ExportWizardOptions) => Promise<ExportWizardResult>;
  previewImport: (options: ImportPreviewOptions) => Promise<ImportPreviewResult>;
  importData: (options: ImportWizardOptions) => Promise<ImportWizardResult>;
}
