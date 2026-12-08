import mysql, { type Pool } from 'mysql2/promise';
import { getMysqlConfig } from '../lib/runtime-mode.ts';

declare global {
  var _mysqlPool: Pool | undefined;
}

export function getMysqlPool(): Pool {
  if (!global._mysqlPool) {
    const cfg = getMysqlConfig();
    global._mysqlPool = mysql.createPool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      database: cfg.database,
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 10000,
      charset: 'utf8mb4',
    });
  }
  return global._mysqlPool;
}
