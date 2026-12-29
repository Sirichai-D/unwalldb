import * as fs from 'node:fs';
import type { ConnectionProfile } from '@shared/types/connection';
import {
  CONNECTION_FILE_FORMAT,
  CONNECTION_FILE_VERSION,
  type DuplicateAction,
  type ImportPreviewEntry,
  type ImportResult,
  type PortableConnection,
} from '@shared/types/connection-transfer';
import type { ConnectionManager } from './connection-manager';

type Kind = 'string' | 'number' | 'boolean' | readonly string[];
type Shape = Record<string, Kind>;

// What a file may hold. Anything not listed here is neither written nor read
const PROFILE: Shape = {
  name: 'string',
  dialect: ['mysql', 'postgres', 'sqlite', 'mongodb'],
  host: 'string',
  port: 'number',
  database: 'string',
  username: 'string',
  filePath: 'string',
  environment: ['development', 'staging', 'production', 'dev', 'prod'],
  readOnly: 'boolean',
  savePassword: 'boolean',
  keepaliveIntervalSec: 'number',
  connectionTimeoutMs: 'number',
  queryTimeoutMs: 'number',
};
const SSL: Shape = { enabled: 'boolean', rejectUnauthorized: 'boolean', caFile: 'string', certFile: 'string', keyFile: 'string' };
const SSH: Shape = {
  enabled: 'boolean',
  host: 'string',
  port: 'number',
  user: 'string',
  authType: ['password', 'privateKey'],
  privateKeyPath: 'string',
  readyTimeoutMs: 'number',
  keepaliveIntervalMs: 'number',
};

// MongoDB URI options that cannot carry a secret
const MONGO_OPTIONS = ['replicaset', 'authsource', 'authmechanism', 'directconnection', 'tls', 'ssl', 'retrywrites', 'w', 'readpreference', 'appname'];

function pick(source: unknown, shape: Shape, where: string): Record<string, any> {
  if (typeof source !== 'object' || source === null || Array.isArray(source)) throw new Error(`${where} is not an object`);
  const out: Record<string, any> = {};
  for (const [key, kind] of Object.entries(shape)) {
    const value = (source as Record<string, unknown>)[key];
    if (value === undefined || value === null) continue;
    const ok =
      typeof kind !== 'string'
        ? kind.includes(value as string)
        : typeof value === kind && (kind !== 'number' || (Number.isFinite(value) && (value as number) >= 0));
    if (!ok) throw new Error(`${where}: "${key}" is not valid`);
    out[key] = value;
  }
  return out;
}

/**
 * The host of a connection without the credentials a MongoDB URI (or a bare "user:password@host",
 * which the adapter puts into one) may carry. What cannot be taken apart surely is refused.
 */
function cleanHost(dialect: string, host: string): { host: string; username?: string } {
  if (dialect !== 'mongodb') {
    if (/[@?]|:\/\//.test(host)) throw new Error('the host holds more than a host name');
    return { host };
  }
  const uri = /^(mongodb(?:\+srv)?:\/\/)([^/?#]*)(\/[^?#@]*)?(?:\?([^#@]*))?$/.exec(host);
  if (!uri) {
    if (/[@?/#]/.test(host)) throw new Error('the MongoDB connection string cannot be read safely');
    return { host };
  }
  const [, scheme, authority, path = '', query = ''] = uri;
  const at = authority.lastIndexOf('@');
  const hosts = authority.slice(at + 1);
  if (!hosts.split(',').every((h) => /^(\[[0-9a-fA-F:.]+\]|[\w.-]+)(:\d+)?$/.test(h))) {
    throw new Error('the MongoDB connection string cannot be read safely');
  }
  const options = query.split('&').filter((o) => MONGO_OPTIONS.includes(o.split('=')[0].toLowerCase()));
  return {
    host: `${scheme}${hosts}${path}${options.length ? `?${options.join('&')}` : ''}`,
    username: at > 0 ? decodeURIComponent(authority.slice(0, at).split(':')[0]) : undefined,
  };
}

function portable(source: unknown, where: string): PortableConnection {
  const out = pick(source, PROFILE, where);
  const { ssl, ssh } = source as ConnectionProfile;
  if (ssl) out.ssl = pick(ssl, SSL, `${where} (SSL)`);
  if (ssh) out.ssh = pick(ssh, SSH, `${where} (SSH)`);
  if (!out.name?.trim() || !out.dialect) throw new Error(`${where} has no name or database type`);
  if (out.host !== undefined) {
    let cleaned: { host: string; username?: string };
    try {
      cleaned = cleanHost(out.dialect, out.host);
    } catch (err: any) {
      throw new Error(`${where}: ${err.message}`);
    }
    out.host = cleaned.host;
    if (cleaned.username && !out.username) out.username = cleaned.username;
  }
  return out as PortableConnection;
}

/** The connection list as a file, to move it to another machine or hand it to a teammate */
export class ConnectionTransferService {
  constructor(private readonly connections: ConnectionManager) {}

  public async exportProfiles(profileIds: string[], filePath: string): Promise<{ count: number }> {
    // listProfiles, not getProfile: that one fills the SSH secrets in
    const picked = (await this.connections.listProfiles()).filter((p) => profileIds.includes(p.id));
    const file = {
      format: CONNECTION_FILE_FORMAT,
      version: CONNECTION_FILE_VERSION,
      // what the import would refuse is refused here, by name, while it can still be unticked
      connections: picked.map((p) => this.checked(p, `Connection "${p.name}"`)),
    };
    fs.writeFileSync(filePath, JSON.stringify(file, null, 2), 'utf8');
    return { count: picked.length };
  }

  private checked(source: unknown, where: string): PortableConnection {
    const connection = portable(source, where);
    const check = this.connections.validateProfile({ id: '', ...connection });
    if (!check.isValid) throw new Error(`${where}: ${check.error}`);
    return connection;
  }

  /** The whole file, or an error: one entry that is not right refuses all of them */
  private read(filePath: string): PortableConnection[] {
    let file: any;
    try {
      file = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err: any) {
      throw new Error(`The file cannot be read as JSON: ${err.message}`);
    }
    if (file?.format !== CONNECTION_FILE_FORMAT || !Array.isArray(file.connections)) {
      throw new Error('This is not an UnwallDB connection file');
    }
    if (file.version !== CONNECTION_FILE_VERSION) throw new Error(`Unknown connection file version: ${file.version}`);
    return file.connections.map((entry: unknown, i: number) => this.checked(entry, `Entry ${i + 1}`));
  }

  public async previewImport(filePath: string): Promise<ImportPreviewEntry[]> {
    const taken = new Set((await this.connections.listProfiles()).map((p) => p.name.trim().toLowerCase()));
    // in file order, so that of two equal names in the file the second is the duplicate
    return this.read(filePath).map(({ name, dialect, host }) => {
      const key = name.trim().toLowerCase();
      const duplicate = taken.has(key);
      taken.add(key);
      return { name, dialect, host, duplicate };
    });
  }

  public async importProfiles(filePath: string, indexes: number[], onDuplicate: DuplicateAction): Promise<ImportResult> {
    const entries = this.read(filePath).filter((_, i) => indexes.includes(i));
    return this.connections.importProfiles(entries, onDuplicate);
  }
}
