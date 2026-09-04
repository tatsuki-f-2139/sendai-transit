// apps/api/src/services/shapeCache.ts — 線形座標のサーバーサイド共有キャッシュ
// line_shapes.geometry_json の JSON.parse は数千点×54路線と重く、
// /api/trips/positions（10秒ポーリング）や全shape一括APIで毎回行うと無駄が大きい。
// パース済み [lat, lon][] をモジュールレベルで保持し、TTL と明示無効化で更新する。

import { sql } from 'drizzle-orm'
import type { DB } from '../db/index'

interface Entry {
  coords: [number, number][] // [lat, lon][]（Leaflet と同じ順序）
}

const CACHE = new Map<number, Entry>()
const TTL_MS = 60 * 60 * 1000 // 1時間
let loadedAt = 0

// GeoJSON 文字列 → [lat, lon][]。FeatureCollection / Geometry 両対応、
// MultiLineString はセグメントを平坦化する（表示・按分用途では十分）。
function parseCoords(geojson: string): [number, number][] {
  try {
    const geo = JSON.parse(geojson) as Record<string, unknown>
    const geometry = (geo.type === 'FeatureCollection'
      ? (geo.features as Record<string, unknown>[])?.[0]?.geometry
      : geo) as Record<string, unknown> | undefined
    if (!geometry) return []
    const raw = geometry.type === 'MultiLineString'
      ? ((geometry.coordinates as [number, number][][]) ?? []).flat()
      : ((geometry.coordinates as [number, number][]) ?? [])
    return raw.map(([lon, lat]) => [lat, lon])
  } catch {
    return []
  }
}

/** 全アクティブ路線のパース済み座標を返す（キャッシュ、TTL 1時間） */
export async function getAllLineCoords(db: DB): Promise<Map<number, [number, number][]>> {
  if (Date.now() - loadedAt > TTL_MS) {
    const [rows] = await db.execute(
      sql`SELECT line_id, geometry_json FROM line_shapes WHERE is_active = 1 AND geometry_json IS NOT NULL`,
    ) as unknown as [{ line_id: number; geometry_json: string }[], unknown]
    CACHE.clear()
    for (const row of rows as { line_id: number; geometry_json: string }[]) {
      const coords = parseCoords(row.geometry_json)
      if (coords.length > 1) CACHE.set(row.line_id, { coords })
    }
    loadedAt = Date.now()
  }
  const out = new Map<number, [number, number][]>()
  for (const [id, e] of CACHE) out.set(id, e.coords)
  return out
}

/** 線形の更新・削除時に呼ぶ。次回アクセスで DB から再ロードされる */
export function invalidateLineCoords(): void {
  CACHE.clear()
  loadedAt = 0
}
