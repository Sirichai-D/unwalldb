import type { ConnectionProfile, DatabaseDialect } from './connection';

export const CONNECTION_FILE_FORMAT = 'unwalldb-connections';
export const CONNECTION_FILE_VERSION = 1;

/** A connection as the file holds it: settings only, never an id or a secret */
export type PortableConnection = Omit<ConnectionProfile, 'id' | 'password'>;

export interface ImportPreviewEntry {
  name: string;
  dialect: DatabaseDialect;
  host?: string;
  /** A saved connection already has this name */
  duplicate: boolean;
}

export type DuplicateAction = 'skip' | 'rename';

export interface ImportResult {
  imported: number;
  skipped: number;
}

export type MissingSecret = 'password' | 'sshPassword';
