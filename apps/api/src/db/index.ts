// apps/api/src/db/index.ts — Drizzle ORM 接続

import { drizzle } from 'drizzle-orm/mysql2'
import mysql from 'mysql2/promise'
import * as schema from './schema.js'

const pool = mysql.createPool({
  // 'localhost' は IPv6(::1) と IPv4(127.0.0.1) を両方試みて AggregateError になるため
  // 明示的に 127.0.0.1 を指定して IPv4 のみに固定する
  host: process.env.DB_HOST ?? '127.0.0.1',
  port: Number(process.env.DB_PORT ?? 3306),
  user: process.env.DB_USER ?? 'sendai_admin',
  password: process.env.DB_PASSWORD ?? '',
  database: process.env.DB_NAME ?? 'sendai_transit',
  waitForConnections: true,
  connectionLimit: 10,
  // stops.stop_lat/lon は DECIMAL(10,7)。既定では文字列で返るため数値に統一する
  // （座標7桁は float64 で精度劣化しない）
  decimalNumbers: true,
})

export const db = drizzle(pool)

/** mysql2 の INSERT 結果から insertId を型安全に取り出す（as any 排除用） */
export function insertIdOf(result: unknown): number {
  return (result as { insertId: number }).insertId
}
export type DB = typeof db
