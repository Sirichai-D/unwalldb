export interface MongoCredentials {
  /** The host as it was, without "user:password@" */
  host: string;
  username: string;
  password: string;
}

/**
 * Takes "user:password@" out of a MongoDB host: a mongodb:// or mongodb+srv:// URI, or a bare
 * "user:password@host". Undefined when it holds no password; throws when it holds one that cannot
 * be read for sure.
 */
export function splitMongoCredentials(host: string): MongoCredentials | undefined {
  const [, scheme, authority, rest] = /^(mongodb(?:\+srv)?:\/\/)?([^/?#]*)([^]*)$/.exec(host.trim())!;
  const unreadable = () =>
    new Error('The username and password in the MongoDB host cannot be read. Percent-encode their special characters, or use the Username and Password fields.');
  // an "@" in the path is a password with an unescaped "/", also when what is before it looks like host:port
  if (rest.split(/[?#]/)[0].includes('@')) throw unreadable();
  const at = authority.lastIndexOf('@');
  if (at < 0) {
    // an "@" further on is a password with an unescaped "?" or "#", unless what is before it is a host
    const isHosts = authority.split(',').every((h) => /^(\[[^\]]*\]|[^:]*)(:\d+)?$/.test(h));
    if (!isHosts && rest.includes('@')) throw unreadable();
    return undefined;
  }
  const colon = authority.slice(0, at).indexOf(':');
  if (colon < 0 || colon === at - 1) return undefined;
  if (colon === 0) throw unreadable();
  try {
    return {
      // without the credentials the driver would take a later "@" (Azure's appName=@account@) for their end
      host: `${scheme ?? ''}${authority.slice(at + 1)}${rest.replace(/@/g, '%40')}`,
      username: decodeURIComponent(authority.slice(0, colon)),
      password: decodeURIComponent(authority.slice(colon + 1, at)),
    };
  } catch {
    throw unreadable();
  }
}
