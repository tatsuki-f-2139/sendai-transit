// apps/api/scripts/lib/applySeed.ts — build が出した seed.sql を DB へ流す（取り込み CLI 共用）
//
// mysql クライアントを使わず mysql2 で流す（Windows に mysql が無くても動く）。
// seed.sql は自然キーで upsert する冪等な SQL なので、何度実行しても同じ状態になる。
import fs from 'node:fs'
import path from 'node:path'
import mysql from 'mysql2/promise'

/** 投入後の件数（取り込みが効いたかの目視用） */
export interface SeedCounts {
  lines_: number
  stops_: number
  line_stops_: number
  trips_: number
  stop_times_: number
  shapes_: number
}

export async function applySeed(buildDir: string, label: string): Promise<void> {
  const sqlPath = path.join(buildDir, 'seed.sql')
  if (!fs.existsSync(sqlPath)) {
    throw new Error(`${sqlPath} がありません。先に ${label}:build を実行してください`)
  }
  const sql = fs.readFileSync(sqlPath, 'utf-8')

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'sendai_admin',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'sendai_transit',
    // seed.sql は数千文で1ファイルなので複数文の実行を許可する
    multipleStatements: true,
  })
  console.log(`接続: ${process.env.DB_USER}@${process.env.DB_HOST}/${process.env.DB_NAME}`)
  try {
    await conn.query(sql)
    const [rows] = await conn.query(
      `SELECT
         (SELECT COUNT(*) FROM \`lines\`)      AS lines_,
         (SELECT COUNT(*) FROM stops)          AS stops_,
         (SELECT COUNT(*) FROM line_stops)     AS line_stops_,
         (SELECT COUNT(*) FROM trips)          AS trips_,
         (SELECT COUNT(*) FROM trip_timetable) AS stop_times_,
         (SELECT COUNT(*) FROM line_shapes)    AS shapes_`,
    )
    console.log('投入後の件数（DB全体）:', (rows as SeedCounts[])[0])
  } finally {
    await conn.end()
  }
}

/** CLI から呼ぶ薄いラッパ。失敗時は終了コード1 */
export function runApplySeed(buildDir: string, label: string): void {
  applySeed(buildDir, label).catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
