import { describe, it, expect } from 'vitest';
import { parseConnectionUrl } from '../../src/renderer/components/dialogs/ConnectionDialog/connection-uri-parser';

describe('parseConnectionUrl', () => {
  it.each([
    ['mysql://app:pw@db.example.com:3307/shop', 'mysql', 3307],
    ['mariadb://app:pw@db.example.com/shop', 'mysql', 3306],
    ['postgres://app:pw@db.example.com/shop', 'postgres', 5432],
    [' PostgreSQL://app:pw@db.example.com:6432/shop ', 'postgres', 6432],
  ])('%s', (url, dialect, port) => {
    expect(parseConnectionUrl(url)).toEqual({
      dialect, host: 'db.example.com', port, username: 'app', password: 'pw', database: 'shop', ssl: false,
    });
  });

  it.each([
    ['mongodb://app:pw@a:27018/shop?replicaSet=rs0&authSource=admin', 'mongodb://a:27018/shop?replicaSet=rs0&authSource=admin', 27018],
    ['mongodb://app:pw@a,b:27018/shop', 'mongodb://a,b:27018/shop', 27017],
    ['mongodb+srv://app:pw@cluster.example.net/shop?w=majority', 'mongodb+srv://cluster.example.net/shop?w=majority', 27017],
  ])('MongoDB keeps the whole URI but the credentials: %s', (url, host, port) => {
    expect(parseConnectionUrl(url)).toEqual({
      dialect: 'mongodb', host, port, username: 'app', password: 'pw', database: 'shop', ssl: false,
    });
  });

  it.each([
    ['mongodb://only@a:27018,b/db?w=1', 'mongodb://a:27018,b/db?w=1'],
    ['mongodb://only:@h/db', 'mongodb://h/db'],
    ['mongodb+srv://only@h/?appName=@acct@', 'mongodb+srv://h/?appName=%40acct%40'],
  ])('MongoDB, a username without a password leaves the host too: %s', (url, host) => {
    expect(parseConnectionUrl(url)).toMatchObject({ host, username: 'only', password: '' });
  });

  it.each(['mysql://a%40b:p%3A%2F%25%40@h/my%20db', 'mongodb://a%40b:p%3A%2F%25%40@h/my%20db'])('decodes %s', (url) => {
    expect(parseConnectionUrl(url)).toMatchObject({ username: 'a@b', password: 'p:/%@', database: 'my db' });
  });

  it('leaves blank what the URL does not have', () => {
    expect(parseConnectionUrl('postgres://localhost')).toMatchObject({ username: '', password: '', database: '', port: 5432 });
    expect(parseConnectionUrl('mongodb://localhost')).toMatchObject({ username: '', password: '', database: '', port: 27017 });
    expect(parseConnectionUrl('mongodb://only@h/db')).toMatchObject({ username: 'only', password: '' });
    expect(parseConnectionUrl('mysql://[::1]:3307/db')).toMatchObject({ host: '::1', port: 3307 });
  });

  it.each([
    ['postgres://h/db?sslmode=require', true],
    ['postgres://h/db?sslmode=verify-ca', true],
    ['postgres://h/db?application_name=x&sslmode=verify-full', true],
    ['mysql://h/db?ssl=true', true],
    ['mongodb://h/db?tls=true', true],
    ['postgres://h/db?sslmode=disable', false],
    ['mongodb://h/db?tls=false', false],
  ])('SSL of %s: %s', (url, ssl) => {
    expect(parseConnectionUrl(url).ssl).toBe(ssl);
  });

  it('reads the ssl-mode of MySQL', () => {
    const ssl = (mode: string) => parseConnectionUrl(`mysql://h/db?ssl-mode=${mode}`).ssl;
    expect(['REQUIRED', 'VERIFY_CA', 'VERIFY_IDENTITY', 'required'].map(ssl)).toEqual([true, true, true, true]);
    expect(['DISABLED', 'PREFERRED'].map(ssl)).toEqual([false, false]);
  });

  it.each([
    '', 'hello', 'redis://u:Secret@h', 'mysql://', 'mongodb://', 'mysql://u:Secret@/db', 'mysql://u:Secret@h:99999/db',
    'mysql://u:Secret@h:port/db', 'postgres://u:%zzSecret@h/db', 'mongodb://u:pa/Secret@h/db',
  ])('refuses "%s" without repeating it', (url) => {
    let message = '';
    try {
      parseConnectionUrl(url);
    } catch (err: any) {
      message = err.message;
    }
    expect(message).toMatch(/URL|MongoDB host/);
    expect(message).not.toContain('Secret');
  });
});
