// apps/api/src/routes/lines.ts — 路線・線形・駅 API
import { Hono } from 'hono'
import { alias } from 'drizzle-orm/mysql-core'
import { eq, or, sql } from 'drizzle-orm'
import { db, insertIdOf } from '../db/index'
import { lines, lineStops, lineShapes, stops, lineConnections } from '../db/schema'
import { serverError, badRequest, notFound } from '../lib/errors'
import { getAllLineCoords, invalidateLineCoords } from '../services/shapeCache'
import { haversineLonLat as haversine } from '../services/geo'

// -------------------------
// 線形データのサーバーサイドキャッシュ（1時間 TTL）
// -------------------------
interface CachedShape {
  geojson: string        // ST_AsGeoJSON の結果
  cachedAt: number       // Date.now()
}
const SHAPE_CACHE = new Map<number, CachedShape>()
const SHAPE_CACHE_TTL = 60 * 60 * 1000 // 1時間

function getShapeCache(lineId: number): string | null {
  const entry = SHAPE_CACHE.get(lineId)
  if (!entry) return null
  if (Date.now() - entry.cachedAt > SHAPE_CACHE_TTL) {
    SHAPE_CACHE.delete(lineId)
    return null
  }
  return entry.geojson
}

function setShapeCache(lineId: number, geojson: string): void {
  SHAPE_CACHE.set(lineId, { geojson, cachedAt: Date.now() })
}

// -------------------------
// 駅スナップ用ジオメトリ計算（サーバーサイド）
// MariaDB(11) は ST_Line_Locate_Point / ST_ClosestPoint 未実装のため、
// line_shapes の geometry_json(LineString) に駅座標を投影して計算する。
// 参考実装: apps/api/scripts/osm/import_all.mjs の projectToLine() / snapStops()
// -------------------------

// GeoJSON geometry を [lon, lat][] の1本の座標列に展開する。
// LineString はそのまま、MultiLineString は端点近接で順序連結する。
function geometryToCoords(geometry: Record<string, unknown>): [number, number][] {
  const type = geometry.type as string
  if (type === 'LineString') {
    return (geometry.coordinates as [number, number][]) ?? []
  }
  if (type === 'MultiLineString') {
    const segs = ((geometry.coordinates as [number, number][][]) ?? []).filter((s) => s.length >= 2)
    if (!segs.length) return []
    const line: [number, number][] = [...segs[0]]
    for (let k = 1; k < segs.length; k++) {
      const s = segs[k]
      const end = line[line.length - 1]
      const start = line[0]
      const dES = haversine(end, s[0])
      const dEE = haversine(end, s[s.length - 1])
      const dSS = haversine(start, s[0])
      const dSE = haversine(start, s[s.length - 1])
      const m = Math.min(dES, dEE, dSS, dSE)
      if (m === dES) line.push(...s.slice(1))
      else if (m === dEE) line.push(...[...s].reverse().slice(1))
      else if (m === dSS) line.unshift(...[...s].reverse().slice(0, -1))
      else line.unshift(...s.slice(0, -1))
    }
    return line
  }
  return []
}

// 線形の累積距離を前計算した投影器を返す。
// 駅ごとに cum 配列を作り直すと O(停留所数×点数) の距離計算が重複するため、1回だけ計算する。
function buildProjector(coords: [number, number][]) {
  const cum = [0]
  for (let i = 1; i < coords.length; i++) cum[i] = cum[i - 1] + haversine(coords[i - 1], coords[i])
  const total = cum[coords.length - 1] || 1

  // 駅(lon,lat)を投影し、position_on_line(0..1) と 乖離(m) を返す
  return function projectToLine(lon: number, lat: number): { pos: number; dist: number } {
    let best = { dist: Infinity, arc: 0 }
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1]
      const b = coords[i]
      // 緯度に応じた局所平面（メートル）へ変換して正射影
      const lat0 = (a[1] * Math.PI) / 180
      const mx = 111320 * Math.cos(lat0)
      const my = 110540
      const bx = (b[0] - a[0]) * mx
      const by = (b[1] - a[1]) * my
      const px = (lon - a[0]) * mx
      const py = (lat - a[1]) * my
      const len2 = bx * bx + by * by || 1
      let t = (px * bx + py * by) / len2
      t = Math.max(0, Math.min(1, t))
      const projx = t * bx
      const projy = t * by
      const d = Math.hypot(px - projx, py - projy)
      if (d < best.dist) best = { dist: d, arc: cum[i - 1] + t * Math.sqrt(len2) }
    }
    return { pos: best.arc / total, dist: best.dist }
  }
}

// Douglas-Peucker 間引き（度単位の直交近似で十分な表示用途）。
// tolerance=0.0005度 ≒ 50m で、数千点の線形を数百点に削減できる。
function simplifyLine(coords: [number, number][], tolerance: number): [number, number][] {
  if (coords.length <= 2) return coords
  const sq = tolerance * tolerance
  const keep = new Array(coords.length).fill(false)
  keep[0] = keep[coords.length - 1] = true
  const stack: [number, number][] = [[0, coords.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()!
    const [ax, ay] = coords[s]
    const [bx, by] = coords[e]
    const dx = bx - ax, dy = by - ay
    const len2 = dx * dx + dy * dy || 1
    let maxD = 0, maxI = -1
    for (let i = s + 1; i < e; i++) {
      const [px, py] = coords[i]
      let t = ((px - ax) * dx + (py - ay) * dy) / len2
      t = Math.max(0, Math.min(1, t))
      const ddx = px - (ax + t * dx), ddy = py - (ay + t * dy)
      const d = ddx * ddx + ddy * ddy
      if (d > maxD) { maxD = d; maxI = i }
    }
    if (maxD > sq && maxI > 0) {
      keep[maxI] = true
      stack.push([s, maxI], [maxI, e])
    }
  }
  return coords.filter((_, i) => keep[i])
}

export const linesRouter = new Hono()

// GET /api/lines/shapes — 全アクティブ路線の線形を一括返却（地図表示用）
// 路線ごとの個別 fetch（N+1）を避ける。座標は間引き済み [lat, lon][]。
// 注意: パスマッチの都合で /:id 系より先に定義すること。
linesRouter.get('/shapes', async (c) => {
  try {
    const all = await getAllLineCoords(db)
    const data = [...all].map(([lineId, coords]) => ({
      lineId,
      coords: simplifyLine(coords, 0.0005),
    }))
    return c.json({ ok: true, data })
  } catch (e) {
    return serverError(c, e, '[lines GET /shapes]')
  }
})

// GET /api/lines — 路線一覧
linesRouter.get('/', async (c) => {
  try {
    const rows = await db.select().from(lines).where(eq(lines.isActive, true))
    return c.json({ ok: true, data: rows })
  } catch (e) {
    return serverError(c, e, '[lines GET /]')
  }
})

// POST /api/lines — 路線新規作成
linesRouter.post('/', async (c) => {
  try {
    const body = await c.req.json<{
      lineName: string
      lineCode?: string
      lineColor?: string
      operator?: string
    }>()
    if (!body.lineName?.trim()) {
      return c.json({ ok: false, error: { name: 'ValidationError', message: '路線名は必須です' } }, 400)
    }
    const [result] = await db.insert(lines).values({
      lineName:  body.lineName.trim(),
      lineCode:  body.lineCode?.trim() || null,
      lineColor: body.lineColor?.trim() || null,
      operator:  body.operator?.trim() || null,
      isActive:  true,
    })
    return c.json({ ok: true, data: { lineId: insertIdOf(result) } }, 201)
  } catch (e) {
    return serverError(c, e, '[lines POST /]')
  }
})

// DELETE /api/lines/:id — 路線削除（論理削除）
linesRouter.delete('/:id', async (c) => {
  const lineId = Number(c.req.param('id'))
  if (isNaN(lineId)) return badRequest(c, 'IDが不正です')
  try {
    await db.update(lines).set({ isActive: false }).where(eq(lines.lineId, lineId))
    SHAPE_CACHE.delete(lineId) // 論理削除後に旧線形がキャッシュから返り続けるのを防ぐ
    invalidateLineCoords()
    return c.json({ ok: true })
  } catch (e) {
    return serverError(c, e, '[lines DELETE /:id]')
  }
})

// GET /api/lines/:id/stops — 路線上の駅一覧
linesRouter.get('/:id/stops', async (c) => {
  const lineId = Number(c.req.param('id'))
  if (isNaN(lineId)) return badRequest(c, 'IDが不正です')
  try {
    const rows = await db
      .select({
        lineStopId: lineStops.lineStopId,
        stopId:     lineStops.stopId,
        stopName:   stops.stopName,
        stopOrder:  lineStops.stopOrder,
        lat:           stops.stopLat,
        lon:           stops.stopLon,
        positionOnLine:  lineStops.positionOnLine,
        distanceToLineM: lineStops.distanceToLineM,
      })
      .from(lineStops)
      .leftJoin(stops, eq(stops.stopId, lineStops.stopId))
      .where(eq(lineStops.lineId, lineId))
      .orderBy(lineStops.stopOrder)
    return c.json({ ok: true, data: rows })
  } catch (e) {
    return serverError(c, e, '[lines GET /:id/stops]')
  }
})

// GET /api/lines/connections?lineId= — 線区同士の接続駅（線区グラフ）
// 欠落駅検出の line_break 判定と、フロントでの経路表示に使う。
// ルート順序の制約: /:id/stops より前に置く（/all-stops と同じ理由）
linesRouter.get('/connections', async (c) => {
  const lineId = Number(c.req.query('lineId') ?? 0)
  try {
    const linesA = alias(lines, 'la')
    const linesB = alias(lines, 'lb')
    const rows = await db
      .select({
        connectionId: lineConnections.connectionId,
        lineIdA: lineConnections.lineIdA,
        lineIdB: lineConnections.lineIdB,
        lineNameA: linesA.lineName,
        lineNameB: linesB.lineName,
        stopId: lineConnections.stopId,
        stopName: stops.stopName,
      })
      .from(lineConnections)
      .leftJoin(linesA, eq(linesA.lineId, lineConnections.lineIdA))
      .leftJoin(linesB, eq(linesB.lineId, lineConnections.lineIdB))
      .leftJoin(stops, eq(stops.stopId, lineConnections.stopId))
      .where(lineId > 0 ? or(eq(lineConnections.lineIdA, lineId), eq(lineConnections.lineIdB, lineId)) : undefined)
      .orderBy(lineConnections.connectionId)
    return c.json({ ok: true, data: rows })
  } catch (e) {
    return serverError(c, e, '[lines GET /connections]')
  }
})

// GET /api/lines/all-stops — 全線区の line_stops（時刻表エディタの停車地追加で全線区から選ぶ用）
linesRouter.get('/all-stops', async (c) => {
  try {
    const rows = await db
      .select({
        lineStopId: lineStops.lineStopId,
        stopId:     lineStops.stopId,
        stopName:   stops.stopName,
        stopOrder:  lineStops.stopOrder,
        lineId:        lineStops.lineId,
        lineName:      lines.lineName,
      })
      .from(lineStops)
      .leftJoin(stops, eq(stops.stopId, lineStops.stopId))
      .leftJoin(lines, eq(lines.lineId, lineStops.lineId))
      .orderBy(lines.lineName, lineStops.stopOrder)
    return c.json({ ok: true, data: rows })
  } catch (e) {
    return serverError(c, e, '[lines GET /all-stops]')
  }
})

// POST /api/lines/:id/stops — 駅を路線に追加
linesRouter.post('/:id/stops', async (c) => {
  const lineId = Number(c.req.param('id'))
  if (isNaN(lineId)) return badRequest(c, 'IDが不正です')
  try {
    const body = await c.req.json<{
      stopName: string
      stopOrder: number
      stopLat?: number
      stopLon?: number
      stopCode?: string
    }>()
    if (!body.stopName?.trim()) {
      return c.json({ ok: false, error: { name: 'ValidationError', message: '停留所名は必須です' } }, 400)
    }
    const stopCode = body.stopCode?.trim() || null
    const stopName = body.stopName.trim()

    // 停留所マスタを確定（stop_code 一致なら再利用、なければ新規作成）
    let stopId: number | null = null
    if (stopCode) {
      const [found] = await db
        .select({ stopId: stops.stopId })
        .from(stops)
        .where(eq(stops.stopCode, stopCode))
        .limit(1)
      stopId = found?.stopId ?? null
    }
    if (stopId == null) {
      const [ins] = await db.insert(stops).values({
        stopCode,
        stopName,
        stopLat: body.stopLat ?? null,
        stopLon: body.stopLon ?? null,
      })
      stopId = insertIdOf(ins)
    }

    const [result] = await db.insert(lineStops).values({
      lineId,
      stopId,
      stopOrder: body.stopOrder ?? 1,
    })
    const lineStopId = insertIdOf(result)
    return c.json({ ok: true, data: { lineStopId, stopId } }, 201)
  } catch (e) {
    return serverError(c, e, '[lines POST /:id/stops]')
  }
})

// PUT /api/lines/:id/stops/:stopId — 駅の情報を更新
linesRouter.put('/:id/stops/:stopId', async (c) => {
  const lineStopId = Number(c.req.param('stopId'))
  if (isNaN(lineStopId)) return badRequest(c, 'IDが不正です')
  try {
    const body = await c.req.json<{
      stopLat?: number | null
      stopLon?: number | null
      stopOrder?: number
      positionOnLine?: number | null
      stopName?: string
    }>()
    // マッピング属性（順序・線上位置）は line_stops を更新
    const lsSet = {
      ...(body.stopOrder   != null       && { stopOrder:   body.stopOrder }),
      ...(body.positionOnLine !== undefined && { positionOnLine: body.positionOnLine }),
    }
    if (Object.keys(lsSet).length) {
      await db.update(lineStops).set(lsSet).where(eq(lineStops.lineStopId, lineStopId))
    }

    // 停留所マスタ属性（停留所名・座標）は紐付く stops を更新（共有駅は全路線に波及する）
    const hasMaster = body.stopLat !== undefined || body.stopLon !== undefined || body.stopName !== undefined
    if (hasMaster) {
      const [ls] = await db
        .select({ stopId: lineStops.stopId })
        .from(lineStops)
        .where(eq(lineStops.lineStopId, lineStopId))
        .limit(1)
      if (ls?.stopId != null) {
        await db.update(stops).set({
          ...(body.stopLat  !== undefined && { stopLat:  body.stopLat }),
          ...(body.stopLon  !== undefined && { stopLon:  body.stopLon }),
          ...(body.stopName !== undefined && { stopName: body.stopName }),
        }).where(eq(stops.stopId, ls.stopId))
      }
    }
    return c.json({ ok: true })
  } catch (e) {
    return serverError(c, e, '[lines PUT /:id/stops/:stopId]')
  }
})

// DELETE /api/lines/:id/stops/:stopId — 駅を路線から削除
linesRouter.delete('/:id/stops/:stopId', async (c) => {
  const lineStopId = Number(c.req.param('stopId'))
  if (isNaN(lineStopId)) return badRequest(c, 'IDが不正です')
  try {
    await db.delete(lineStops).where(eq(lineStops.lineStopId, lineStopId))
    return c.json({ ok: true })
  } catch (e) {
    return serverError(c, e, '[lines DELETE /:id/stops/:stopId]')
  }
})

// GET /api/lines/:id/shape — 路線の線形 GeoJSON
// GEOMETRY カラムが存在すれば ST_AsGeoJSON() で高速取得、なければ geometry_json にフォールバック
// ?raw=1 — 線形エディタ用。geometry_json を保存されたままの文字列で返す。
//   ST_AsGeoJSON は再シリアライズされ FeatureCollection のラッパ/properties が失われるため、
//   また SHAPE_CACHE は DB 直更新を取りこぼすため、raw ではどちらも経由しない。
linesRouter.get('/:id/shape', async (c) => {
  const lineId = Number(c.req.param('id'))
  if (isNaN(lineId)) return badRequest(c, 'IDが不正です')

  if (c.req.query('raw') === '1') {
    try {
      const [rawRows] = await db.execute(
        sql`SELECT geometry_json, geometry_type, coordinates_count, source_url, updated_at
            FROM line_shapes
            WHERE line_id = ${lineId} AND is_active = 1
            LIMIT 1`
      ) as unknown as [Record<string, unknown>[], unknown]

      const row = (rawRows as Record<string, unknown>[])?.[0]
      if (!row) return notFound(c)

      const geometryJson = (row.geometry_json as string | null) ?? null
      return c.json({
        ok: true,
        data: {
          lineId,
          geometryJson,
          geometryType: row.geometry_type ?? null,
          coordinatesCount: row.coordinates_count ?? null,
          sourceUrl: row.source_url ?? null,
          updatedAt: row.updated_at ?? null,
          byteLength: geometryJson ? Buffer.byteLength(geometryJson, 'utf8') : 0,
          source: 'raw',
        },
      })
    } catch (e) {
      return serverError(c, e, '[lines GET /:id/shape?raw=1]')
    }
  }

  // キャッシュヒット
  const cached = getShapeCache(lineId)
  if (cached) {
    c.header('X-Cache', 'HIT')
    return c.json({ ok: true, data: { lineId, geometryJson: cached, source: 'cache' } })
  }

  try {
    // geometry_data (GEOMETRY) が存在するか確認して取得
    const [rows] = await db.execute(
      sql`SELECT
            line_shape_id,
            CASE WHEN geometry_data IS NOT NULL
              THEN ST_AsGeoJSON(geometry_data)
              ELSE NULL
            END AS geojson,
            geometry_json AS fallback
          FROM line_shapes
          WHERE line_id = ${lineId} AND is_active = 1
          LIMIT 1`
    ) as unknown as [Record<string, unknown>[], unknown]

    const row = (rows as Record<string, unknown>[])?.[0]
    if (!row) return notFound(c)

    // GEOMETRY優先、なければテキストのGeoJSONにフォールバック
    const geojson: string | null = (row.geojson as string | null) ?? (row.fallback as string | null) ?? null
    const source = row.geojson ? 'spatial' : 'json_text'

    if (geojson) setShapeCache(lineId, geojson)

    c.header('X-Cache', 'MISS')
    c.header('X-Shape-Source', source)
    return c.json({ ok: true, data: { lineId, geometryJson: geojson, source } })
  } catch (e) {
    return serverError(c, e, '[lines GET /:id/shape]')
  }
})

// POST /api/lines/:id/shape — 線形データを保存（URL取得 or 直接JSON）
// body: { url: string } または { geojson: string }
linesRouter.post('/:id/shape', async (c) => {
  const lineId = Number(c.req.param('id'))
  if (isNaN(lineId)) return badRequest(c, 'IDが不正です')

  try {
    const body = await c.req.json<{ url?: string; geojson?: string }>()

    // --- GeoJSON を取得 ---
    let rawJson: string
    if (body.url) {
      // URL からサーバーサイドで取得（CORS回避）
      const res = await fetch(body.url, {
        headers: { 'User-Agent': 'SendaiTransit/1.0' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) {
        return c.json({
          ok: false,
          error: { name: 'FetchError', message: `URL取得失敗: HTTP ${res.status}` },
        }, 422)
      }
      rawJson = await res.text()
    } else if (body.geojson) {
      rawJson = body.geojson
    } else {
      return c.json({
        ok: false,
        error: { name: 'ValidationError', message: 'url または geojson が必要です' },
      }, 400)
    }

    // --- GeoJSON パース・バリデーション ---
    let geo: Record<string, unknown>
    try {
      geo = JSON.parse(rawJson)
    } catch {
      return c.json({
        ok: false,
        error: { name: 'ParseError', message: '有効な JSON ではありません' },
      }, 422)
    }

    // FeatureCollection または Geometry を許容
    const geometry: Record<string, unknown> =
      (geo.type === 'FeatureCollection'
        ? (geo.features as Record<string, unknown>[])?.[0]?.geometry
        : geo) as Record<string, unknown>

    if (!geometry || !['LineString', 'MultiLineString'].includes(geometry.type as string)) {
      return c.json({
        ok: false,
        error: {
          name: 'ValidationError',
          message: `対応形式は LineString / MultiLineString です (got: ${geometry?.type ?? 'unknown'})`,
        },
      }, 422)
    }

    const coords = geometry.coordinates as unknown[]
    const coordCount = geometry.type === 'MultiLineString'
      ? (coords as unknown[][]).reduce((s, seg) => s + seg.length, 0)
      : coords.length

    // --- DB に保存（UPSERT）---
    await db.execute(
      sql`INSERT INTO line_shapes (line_id, geometry_json, geometry_type, coordinates_count, source_url, is_active)
          VALUES (
            ${lineId},
            ${rawJson},
            ${geometry.type as string},
            ${coordCount},
            ${body.url ?? null},
            1
          )
          ON DUPLICATE KEY UPDATE
            geometry_json        = VALUES(geometry_json),
            geometry_type        = VALUES(geometry_type),
            coordinates_count    = VALUES(coordinates_count),
            source_url           = VALUES(source_url),
            geometry_data        = NULL,
            last_updated_from_source = CURRENT_TIMESTAMP,
            updated_at           = CURRENT_TIMESTAMP`
    )

    // --- geometry_data (GEOMETRY型) に変換 ---
    let spatialOk = false
    try {
      await db.execute(
        sql`UPDATE line_shapes
            SET geometry_data = ST_GeomFromGeoJSON(geometry_json, 1, 4326)
            WHERE line_id = ${lineId}`
      )
      spatialOk = true
    } catch {
      // MariaDB が ST_GeomFromGeoJSON に非対応でも geometry_json は保存済みなので続行
    }

    // キャッシュをクリア
    SHAPE_CACHE.delete(lineId)
    invalidateLineCoords()

    return c.json({
      ok: true,
      data: {
        lineId,
        geometryType: geometry.type,
        coordinatesCount: coordCount,
        spatialConverted: spatialOk,
        note: '次に「駅を路線にスナップ」を実行して position_on_line を更新してください',
      },
    }, 201)
  } catch (e) {
    return serverError(c, e, '[lines POST /:id/shape]')
  }
})

// POST /api/lines/shape-cache/clear — 線形キャッシュをクリア（線形更新後に呼ぶ）
// SHAPE_CACHE（GET /:id/shape 用）だけでなく、getAllLineCoords のキャッシュ
// （GET /shapes と /trips/positions が使用）も無効化しないと、DB直更新した線形が反映されない
linesRouter.post('/shape-cache/clear', (c) => {
  const before = SHAPE_CACHE.size
  SHAPE_CACHE.clear()
  invalidateLineCoords()
  return c.json({ ok: true, cleared: before })
})

// POST /api/lines/:id/snap-stops
// 駅の position_on_line / distance_to_line_m をサーバーサイド(TypeScript)で計算・保存。
// 【役割】路線形状(geometry_json)と駅座標から各駅の「路線上の位置」を算出する。
//         これにより車両位置の按分計算が直線ではなく路線形状に沿って行われる。
// 【実装】MariaDB(11) は ST_Line_Locate_Point / ST_ClosestPoint 未実装のため、
//         geometry_json(LineString) に駅座標を投影する JS 実装で計算する。
linesRouter.post('/:id/snap-stops', async (c) => {
  const lineId = Number(c.req.param('id'))
  if (isNaN(lineId)) return badRequest(c, 'IDが不正です')

  try {
    // 1. 線形 GeoJSON を取得
    const [shapeRows] = await db.execute(
      sql`SELECT geometry_json FROM line_shapes WHERE line_id = ${lineId} AND is_active = 1 LIMIT 1`
    ) as unknown as [{ geometry_json: string | null }[], unknown]

    const rawJson = (shapeRows as { geometry_json: string | null }[])?.[0]?.geometry_json
    if (!rawJson) {
      return c.json({
        ok: false,
        error: {
          name: 'NoGeometry',
          message: `line_id=${lineId} の線形データ(geometry_json)が未設定です。先に線形データをインポートしてください。`,
        },
      }, 422)
    }

    // 2. GeoJSON をパースして座標列に展開
    let coords: [number, number][]
    try {
      const geo = JSON.parse(rawJson) as Record<string, unknown>
      const geometry: Record<string, unknown> =
        (geo.type === 'FeatureCollection'
          ? (geo.features as Record<string, unknown>[])?.[0]?.geometry
          : geo) as Record<string, unknown>
      coords = geometryToCoords(geometry ?? {})
    } catch {
      return c.json({
        ok: false,
        error: { name: 'ParseError', message: 'geometry_json が有効な GeoJSON ではありません' },
      }, 422)
    }

    if (coords.length < 2) {
      return c.json({
        ok: false,
        error: { name: 'NoGeometry', message: '線形の座標数が不足しています（2点以上必要）' },
      }, 422)
    }

    // 3. 座標を持つ駅を取得（座標は stops テーブルに格納されているため JOIN する）
    const [stnRows] = await db.execute(
      sql`SELECT ls.line_stop_id AS id, s.stop_lon AS lon, s.stop_lat AS lat
            FROM line_stops ls
            JOIN stops s ON s.stop_id = ls.stop_id
            WHERE ls.line_id = ${lineId}
              AND s.stop_lat IS NOT NULL
              AND s.stop_lon IS NOT NULL`
    ) as unknown as [{ id: number; lon: number; lat: number }[], unknown]

    // 4. 各駅を線形に投影して position_on_line / distance_to_line_m を一括更新
    //    投影は累積距離を前計算した projector で行い、UPDATE は CASE 式1文にまとめる
    const project = buildProjector(coords)
    const results: { id: number; pos: number; dist: number }[] = []
    for (const st of (stnRows as { id: number; lon: number; lat: number }[])) {
      const { pos, dist } = project(Number(st.lon), Number(st.lat))
      if (!Number.isFinite(pos) || !Number.isFinite(dist)) continue // 非有限値は更新しない
      results.push({ id: st.id, pos, dist })
    }
    if (results.length) {
      const posCases  = sql.join(results.map((r) => sql`WHEN ${r.id} THEN ${r.pos}`), sql` `)
      const distCases = sql.join(results.map((r) => sql`WHEN ${r.id} THEN ${r.dist}`), sql` `)
      const ids = sql.join(results.map((r) => sql`${r.id}`), sql`, `)
      await db.execute(
        sql`UPDATE line_stops
            SET position_on_line   = CASE line_stop_id ${posCases} END,
                distance_to_line_m = CASE line_stop_id ${distCases} END
            WHERE line_stop_id IN (${ids})`,
      )
    }
    const updated = results.length

    // 5. 処理結果確認：未設定の停留所数などを返す
    const [stats] = await db.execute(
      sql`SELECT
            COUNT(*) AS total,
            SUM(position_on_line IS NOT NULL) AS snapped,
            SUM(position_on_line IS NULL) AS not_snapped,
            MIN(position_on_line) AS pos_min,
            MAX(position_on_line) AS pos_max,
            MAX(distance_to_line_m) AS max_distance_m
          FROM line_stops WHERE line_id = ${lineId}`
    ) as unknown as [Record<string, unknown>[], unknown]

    const stat = (stats as Record<string, unknown>[])?.[0]

    return c.json({
      ok: true,
      data: {
        updatedRows: updated,
        total:       stat?.total,
        snapped:     stat?.snapped,
        notSnapped:  stat?.not_snapped,
        posRange:    [stat?.pos_min, stat?.pos_max],
        maxDistanceM: stat?.max_distance_m,
      },
    })
  } catch (e) {
    return serverError(c, e, '[lines POST /:id/snap-stops]')
  }
})
