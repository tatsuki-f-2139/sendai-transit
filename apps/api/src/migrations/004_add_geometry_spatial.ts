/**
 * Migration 004: line_shapes に MariaDB GEOMETRY 型カラムを追加
 *
 * 実行: npx tsx src/migrations/004_add_geometry_spatial.ts
 *
 * 変更内容:
 *  - line_shapes.geometry_data GEOMETRY カラム追加
 *  - 既存の geometry_json (GeoJSON text) から ST_GeomFromGeoJSON() で変換・移行
 *  - SPATIAL INDEX 追加
 *
 * 後方互換: geometry_json カラムは残す（削除は手動で）
 */

import 'dotenv/config'
import mysql from 'mysql2/promise'

async function main(): Promise<void> {
  const conn = await mysql.createConnection({
    host:     process.env.DB_HOST     ?? '127.0.0.1',
    port:     Number(process.env.DB_PORT ?? 3307),
    user:     process.env.DB_USER     ?? 'odti_admin',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME     ?? 'odti_e231',
  })

  console.log('【Migration 004】line_shapes に GEOMETRY カラムを追加')
  console.log('='.repeat(60))

  try {
    // ステップ1: カラム存在確認
    console.log('\n[1/4] geometry_data カラムの存在確認...')
    const [cols] = await conn.execute<mysql.RowDataPacket[]>(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'line_shapes'
        AND COLUMN_NAME = 'geometry_data'
    `)

    if (cols.length > 0) {
      console.log('✅ geometry_data カラムは既に存在します')
    } else {
      // ステップ2: GEOMETRY カラム追加
      console.log('\n[2/4] geometry_data GEOMETRY カラムを追加中...')
      await conn.execute(`
        ALTER TABLE line_shapes
        ADD COLUMN geometry_data GEOMETRY DEFAULT NULL
          COMMENT 'MariaDB Spatial型（WGS84 SRID 4326）'
      `)
      console.log('✅ カラム追加完了')
    }

    // ステップ3: 既存 GeoJSON → GEOMETRY に変換・移行
    console.log('\n[3/4] geometry_json → geometry_data に移行中...')
    const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
      SELECT line_shape_id, geometry_json FROM line_shapes
      WHERE geometry_json IS NOT NULL AND geometry_data IS NULL
    `)

    let migrated = 0
    let failed = 0
    for (const row of rows) {
      try {
        await conn.execute(
          `UPDATE line_shapes
           SET geometry_data = ST_GeomFromGeoJSON(?, 1, 4326)
           WHERE line_shape_id = ?`,
          [row.geometry_json, row.line_shape_id],
        )
        migrated++
      } catch (e) {
        console.warn(`  ⚠ line_shape_id=${row.line_shape_id} 変換失敗:`, (e as Error).message)
        failed++
      }
    }
    console.log(`  移行完了: ${migrated} 件 / 失敗: ${failed} 件`)

    // ステップ4: SPATIAL INDEX 追加
    console.log('\n[4/4] SPATIAL INDEX を確認・追加中...')
    const [idxRows] = await conn.execute<mysql.RowDataPacket[]>(`
      SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'line_shapes'
        AND INDEX_NAME = 'spatial_geometry_data'
    `)

    if (idxRows.length > 0) {
      console.log('✅ SPATIAL INDEX は既に存在します')
    } else {
      const [nullCount] = await conn.execute<mysql.RowDataPacket[]>(
        'SELECT COUNT(*) AS cnt FROM line_shapes WHERE geometry_data IS NULL',
      )
      if ((nullCount[0] as mysql.RowDataPacket).cnt === 0) {
        await conn.execute(
          'CREATE SPATIAL INDEX spatial_geometry_data ON line_shapes (geometry_data)',
        )
        console.log('✅ SPATIAL INDEX 追加完了')
      } else {
        console.log(`  ⚠ geometry_data が NULL の行があるため SPATIAL INDEX はスキップ`)
        console.log('    全行に geometry_data 設定後、手動で実行:')
        console.log('    CREATE SPATIAL INDEX spatial_geometry_data ON line_shapes (geometry_data);')
      }
    }

    // 最終確認
    console.log('\n--- 最終確認 ---')
    const [summary] = await conn.execute<mysql.RowDataPacket[]>(`
      SELECT
        COUNT(*) AS total,
        SUM(geometry_data IS NOT NULL) AS with_geometry,
        SUM(geometry_data IS NULL) AS without_geometry
      FROM line_shapes
    `)
    const s = summary[0] as mysql.RowDataPacket
    console.log('  総レコード数:', s.total)
    console.log('  geometry_data 設定済み:', s.with_geometry)
    console.log('  geometry_data 未設定:', s.without_geometry)

    console.log('\n' + '='.repeat(60))
    console.log('✅ Migration 004 完了')
    console.log('\n次ステップ: API を再起動（geometry_data を使った高速取得が有効になります）')
  } catch (e) {
    console.error('\n❌ エラー:', (e as Error).message)
    process.exit(1)
  } finally {
    await conn.end()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
