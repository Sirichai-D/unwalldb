/** MongoDB document view. Documents cross processes as Extended JSON text, so their BSON types survive. */
export interface MongoTarget {
  sessionId: string;
  database: string;
  collection: string;
}

export interface MongoFindOptions extends MongoTarget {
  /** MongoDB query, as Extended JSON */
  filter?: string;
  sort?: string;
  skip: number;
  limit: number;
}

export interface MongoDocument {
  /** Canonical Extended JSON of _id */
  id: string;
  /** The whole document, formatted: what the editor opens with */
  text: string;
}

export interface MongoFindResult {
  success: boolean;
  documents: MongoDocument[];
  /** Undefined when counting failed or took too long */
  total?: number;
  /** total is the collection's stored estimate (no filter) */
  isEstimate?: boolean;
  hasMore: boolean;
  error?: string;
}

export interface MongoWriteResult {
  success: boolean;
  deleted?: number;
  error?: string;
}

export interface MongoDocumentApi {
  find: (options: MongoFindOptions) => Promise<MongoFindResult>;
  insert: (payload: MongoTarget & { text: string }) => Promise<MongoWriteResult>;
  /** `original` is the text as loaded: the save is refused if the stored document no longer matches it */
  replace: (payload: MongoTarget & { original: string; text: string }) => Promise<MongoWriteResult>;
  delete: (payload: MongoTarget & { ids: string[] }) => Promise<MongoWriteResult>;
}
