import type { DatabaseDialect } from '@shared/types/connection';
import { splitMongoCredentials } from '@shared/mongo-uri';

export interface ParsedConnectionUrl {
  dialect: DatabaseDialect;
  /** For MongoDB the whole URI without its credentials: it can hold more hosts, and options */
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
  ssl: boolean;
}

const DIALECTS: Record<string, { dialect: DatabaseDialect; port: number }> = {
  mysql: { dialect: 'mysql', port: 3306 },
  mariadb: { dialect: 'mysql', port: 3306 },
  postgres: { dialect: 'postgres', port: 5432 },
  postgresql: { dialect: 'postgres', port: 5432 },
  mongodb: { dialect: 'mongodb', port: 27017 },
  'mongodb+srv': { dialect: 'mongodb', port: 27017 },
};

/** Reads a connection URL. The messages it throws never repeat the URL, which can hold a password. */
export function parseConnectionUrl(text: string): ParsedConnectionUrl {
  const [, scheme = '', rest = ''] = /^([a-z+]+):\/\/(.*)$/i.exec(text.trim()) ?? [];
  const known = DIALECTS[scheme.toLowerCase()];
  if (!known) {
    throw new Error('Unsupported URL. It must start with mysql://, mariadb://, postgres://, postgresql://, mongodb:// or mongodb+srv://');
  }
  // new URL() refuses a MongoDB URI with more than one host
  const uri = `${scheme.toLowerCase()}://${rest}`;
  const mongo = known.dialect === 'mongodb' ? splitMongoCredentials(uri) : undefined;
  const parts = /^(?:([^/?#]*)@)?(\[[^\]]+\]|[^:/?#,]+)(?::(\d+))?(,[^/?#]*)?(?:\/([^?#]*))?(?:\?([^#]*))?$/.exec(rest);
  const port = Number(parts?.[3] ?? known.port);
  if (!parts || port < 1 || port > 65535 || (parts[4] && known.dialect !== 'mongodb')) {
    throw new Error('This URL cannot be read. Expected scheme://user:password@host:port/database');
  }
  const [, userInfo = '', host, , , database = '', query = ''] = parts;
  const colon = userInfo.indexOf(':');
  // a username without a password, which splitMongoCredentials leaves in; a later "@" is encoded as it does
  const mongoHost = mongo?.host ?? (userInfo ? `${scheme.toLowerCase()}://${rest.slice(userInfo.length + 1).replace(/@/g, '%40')}` : uri);
  try {
    return {
      dialect: known.dialect,
      host: known.dialect === 'mongodb' ? mongoHost : host.replace(/^\[|\]$/g, ''),
      port,
      username: decodeURIComponent(colon < 0 ? userInfo : userInfo.slice(0, colon)),
      password: colon < 0 ? '' : decodeURIComponent(userInfo.slice(colon + 1)),
      database: decodeURIComponent(database),
      ssl: /(^|&)(sslmode=(require|verify-ca|verify-full)|ssl-mode=(required|verify_ca|verify_identity)|(ssl|tls)=true)(&|$)/i.test(query),
    };
  } catch {
    throw new Error('This URL cannot be read: a "%" in it must be written as %25');
  }
}
