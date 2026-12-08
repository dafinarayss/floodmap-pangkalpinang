export type DbClientMode = 'postgres' | 'mysql';
export type AuthMode = 'firebase' | 'local';

export function getDbClientMode(): DbClientMode {
  const explicit = (process.env.DB_CLIENT || '').trim().toLowerCase();
  if (explicit === 'mysql') return 'mysql';
  if (explicit === 'postgres' || explicit === 'postgresql' || explicit === 'pg') {
    return 'postgres';
  }
  const hasCloudPostgres = Boolean(
    (process.env.SQL_HOST && process.env.SQL_HOST.trim()) ||
      (process.env.SQL_DB_NAME && process.env.SQL_DB_NAME.trim()) ||
      (process.env.DATABASE_URL && process.env.DATABASE_URL.trim()),
  );
  return hasCloudPostgres ? 'postgres' : 'mysql';
}

export function isMysqlMode(): boolean {
  return getDbClientMode() === 'mysql';
}

export function getAuthMode(): AuthMode {
  return isMysqlMode() ? 'local' : 'firebase';
}

export function getMysqlConfig() {
  const portNum = Number(process.env.MYSQL_PORT || '3306');
  return {
    host: (process.env.MYSQL_HOST || '127.0.0.1').trim() || '127.0.0.1',
    port: Number.isInteger(portNum) && portNum > 0 && portNum <= 65535 ? portNum : 3306,
    user: (process.env.MYSQL_USER || 'root').trim() || 'root',
    password: process.env.MYSQL_PASSWORD ?? '',
    database: (process.env.MYSQL_DATABASE || 'floodmap_pangkalpinang').trim() || 'floodmap_pangkalpinang',
  };
}
