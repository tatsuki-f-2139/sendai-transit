// apps/api/scripts/subway/load.ts — build.ts が出した seed.sql を DB へ流す
//
//   pnpm --filter @sendai/api subway:load
//
// mysql クライアントを使わず mysql2 で流す（Windows に mysql が無くても動く）。
// seed.sql は自然キーで upsert する冪等な SQL なので、何度実行しても同じ状態になる。
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import mysql from 'mysql2/promise'
import { BUILD_DIR } from './sources'

async function main(): Promise<void> {
  const sqlPath = path.join(BUILD_DIR, 'seed.sql')
  if (!fs.existsSync(sqlPath)) {
    throw new Error(`${sqlPath} がありません。先に subway:build を実行してください`)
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
         (SELECT COUNT(*) FROM \`lines\`)        AS lines_,
         (SELECT COUNT(*) FROM stops)            AS stops_,
         (SELECT COUNT(*) FROM line_stops)       AS line_stops_,
         (SELECT COUNT(*) FROM trips)            AS trips_,
         (SELECT COUNT(*) FROM trip_timetable)   AS stop_times_,
         (SELECT COUNT(*) FROM line_shapes)      AS shapes_`,
    )
    console.log('投入後の件数:', (rows as Record<string, number>[])[0])
  } finally {
    await conn.end()
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
