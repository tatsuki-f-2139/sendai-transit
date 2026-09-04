// apps/api/src/routes/timetable.ts — 時刻表エディタ API
import { Hono } from 'hono'
import type { Context } from 'hono'
import { and, eq, inArray, like } from 'drizzle-orm'
import { db, insertIdOf } from '../db/index'
import { trips, tripTimetable, timetableRevisions, stops, lineStops, lines } from '../db/schema'
import { serverError, badRequest, notFound } from '../lib/errors'
import { mergeTrips } from '../services/mergeTrips'
import {
  DAY_MAX, TimetableError, summarizeStops, planImport, applyImport, bulkInsertStops,
} from '../services/timetableImport'
import { detectGaps } from '../services/stopSuggest'
import { invalidateTimetableSnapshot } from '../services/timetableSnapshot'
import type { TimetableDocument, ImportResolution } from '@sendai/types'

export const timetableRouter = new Hono()

// GET /api/timetable/revisions — 改正一覧
timetableRouter.get('/revisions', async (c) => {
  try {
    const rows = await db.select().from(timetableRevisions).orderBy(timetableRevisions.revisionId)
    return c.json({ ok: true, data: rows })
  } catch (e) {
    return serverError(c, e, '[timetable GET /revisions]')
  }
})

// POST /api/timetable/revisions — 改正新規作成
timetableRouter.post('/revisions', async (c) => {
  try {
    const body = await c.req.json<{
      revisionCode: string
      revisionName?: string
      validFrom?: string
    }>()
    if (!body.revisionCode?.trim()) {
      return c.json({ ok: false, error: { name: 'ValidationError', message: '改正コードは必須です' } }, 400)
    }
    const [result] = await db.insert(timetableRevisions).values({
      revisionCode: body.revisionCode.trim(),
      revisionName: body.revisionName?.trim() || null,
      validFrom:    body.validFrom || null,
      isActive:     true,
    })
    return c.json({ ok: true, data: { revisionId: insertIdOf(result) } }, 201)
  } catch (e) {
    return serverError(c, e, '[timetable POST /revisions]')
  }
})

// PATCH /api/timetable/revisions/:id — 改正の表示ON/OFF（is_active）を切替
// 在線表示(/api/trips/positions・/api/public/v1/positions)がこの is_active を読む。
timetableRouter.patch('/revisions/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) return badRequest(c, 'revisionId が不正です')
    const body = await c.req.json<{ isActive: boolean }>()
    if (typeof body.isActive !== 'boolean') return badRequest(c, 'isActive(boolean) は必須です')
    const [res] = await db.update(timetableRevisions)
      .set({ isActive: body.isActive })
      .where(eq(timetableRevisions.revisionId, id))
    if (!res.affectedRows) return notFound(c, '改正が見つかりません')
    // 本番地図はスナップショット(10分TTL)経由なので即時反映のため失効させる
    invalidateTimetableSnapshot()
    return c.json({ ok: true, data: { revisionId: id, isActive: body.isActive } })
  } catch (e) {
    return serverError(c, e, '[timetable PATCH /revisions/:id]')
  }
})

// GET /api/timetable/trips?revisionId=&lineId= — 便一覧
timetableRouter.get('/trips', async (c) => {
  const revisionId = Number(c.req.query('revisionId') ?? 0)
  const lineId     = Number(c.req.query('lineId')     ?? 0)
  try {
    const conditions = []
    if (revisionId > 0) conditions.push(eq(trips.revisionId, revisionId))
    if (lineId     > 0) conditions.push(eq(trips.lineId,     lineId))
    const rows = await db
      .select({
        tripId:    trips.tripId,
        tripNo:    trips.tripNo,
        tripType:  trips.tripType,
        lineId:     trips.lineId,
        serviceDate:trips.serviceDate,
        revisionId: trips.revisionId,
        isActive:   trips.isActive,
      })
      .from(trips)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(trips.tripNo)
    return c.json({ ok: true, data: rows })
  } catch (e) {
    return serverError(c, e, '[timetable GET /trips]')
  }
})

// GET /api/timetable/search?q=<便名の部分一致>&limit= — 時刻照会用の候補検索
// 同一便名が複数あるため、始発/終着/停留所数のサマリを付けて便を区別できるようにする。
// 読み取り専用の GET（本番 Caddy でも公開＝ログイン不要）。
timetableRouter.get('/search', async (c) => {
  const q = (c.req.query('q') ?? '').trim()
  if (!q) return c.json({ ok: true, data: [] })
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit') ?? 30) || 30))
  try {
    // LIKE のワイルドカード（% _ \）をエスケープして部分一致にする（値自体はパラメータ化済み）
    const escaped = q.replace(/[\\%_]/g, (ch) => `\\${ch}`)
    const tripRows = await db
      .select({
        tripId:   trips.tripId,
        tripNo:   trips.tripNo,
        tripType: trips.tripType,
        lineId:    trips.lineId,
        lineName:  lines.lineName,
        isActive:  trips.isActive,
      })
      .from(trips)
      .leftJoin(lines, eq(lines.lineId, trips.lineId))
      .where(like(trips.tripNo, `%${escaped}%`))
      .orderBy(trips.tripNo, trips.tripId)
      .limit(limit)
    if (tripRows.length === 0) return c.json({ ok: true, data: [] })

    // 候補の始発/終着サマリ用に停車地を一括取得（summarizeStops で組み立て）
    const ids = tripRows.map((t) => t.tripId)
    const stopRows = await db
      .select({
        tripId:      tripTimetable.tripId,
        stopSequence: tripTimetable.stopSequence,
        arrivalTime:  tripTimetable.arrivalTime,
        departureTime:tripTimetable.departureTime,
        stopName:  stops.stopName,
      })
      .from(tripTimetable)
      .leftJoin(stops, eq(stops.stopId, tripTimetable.stopId))
      .where(inArray(tripTimetable.tripId, ids))
      .orderBy(tripTimetable.tripId, tripTimetable.stopSequence)
    const stopsByTrip = new Map<number, typeof stopRows>()
    for (const s of stopRows) {
      if (!stopsByTrip.has(s.tripId)) stopsByTrip.set(s.tripId, [])
      stopsByTrip.get(s.tripId)!.push(s)
    }

    const data = tripRows.map((t) => ({
      tripId:   t.tripId,
      tripNo:   t.tripNo,
      tripType: t.tripType,
      lineId:    t.lineId,
      lineName:  t.lineName,
      isActive:  t.isActive,
      ...summarizeStops(stopsByTrip.get(t.tripId) ?? []),
    }))
    return c.json({ ok: true, data })
  } catch (e) {
    return serverError(c, e, '[timetable GET /search]')
  }
})

// POST /api/timetable/import/plan — JSON を検証し投入計画を返す（DB 書き込みなし）
// 同一便名が2本以上ある便は needsResolution に載り、apply には resolutions が要る
timetableRouter.post('/import/plan', async (c) => {
  try {
    const doc = await c.req.json<TimetableDocument>()
    const plan = await planImport(db, doc)
    return c.json({ ok: true, data: plan })
  } catch (e) {
    return timetableError(c, e) ?? serverError(c, e, '[timetable POST /import/plan]')
  }
})

// POST /api/timetable/import/apply — plan と同じ JSON に resolutions を添えて実行
// リクエスト全体で1トランザクション。未解決が1件でもあれば 409 で何も書き込まない
timetableRouter.post('/import/apply', async (c) => {
  try {
    const body = await c.req.json<{ document: TimetableDocument; resolutions?: ImportResolution[] }>()
    if (!body?.document) return badRequest(c, 'document は必須です')
    const result = await db.transaction((tx) => applyImport(tx, body.document, body.resolutions ?? []))
    return c.json({ ok: true, data: result })
  } catch (e) {
    // 輻輳は 409（候補を返して選ばせる）。それ以外の検証エラーは 400
    if (e instanceof TimetableError && e.name === 'AmbiguousTripError') {
      return c.json({ ok: false, error: { name: e.name, message: e.message }, data: e.details }, 409)
    }
    return timetableError(c, e) ?? serverError(c, e, '[timetable POST /import/apply]')
  }
})

// GET /api/timetable/duplicates?revisionId=&lineId= — 同一便名が輻輳（2本以上）する便グループ
// 結合ダイアログ用に、各便の区間・時刻・停留所数・在線状態のサマリを付けて返す
timetableRouter.get('/duplicates', async (c) => {
  const revisionId = Number(c.req.query('revisionId') ?? 0)
  const lineId     = Number(c.req.query('lineId')     ?? 0)
  try {
    const conditions = []
    if (revisionId > 0) conditions.push(eq(trips.revisionId, revisionId))
    if (lineId     > 0) conditions.push(eq(trips.lineId,     lineId))
    const tripRows = await db
      .select({
        tripId:   trips.tripId,
        tripNo:   trips.tripNo,
        tripType: trips.tripType,
        lineId:    trips.lineId,
        isActive:  trips.isActive,
      })
      .from(trips)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(trips.tripNo, trips.tripId)

    // 便名ごとにグループ化し、2本以上のものだけ残す
    const groups = new Map<string, typeof tripRows>()
    for (const t of tripRows) {
      if (!groups.has(t.tripNo)) groups.set(t.tripNo, [])
      groups.get(t.tripNo)!.push(t)
    }
    const dupGroups = [...groups.entries()].filter(([, arr]) => arr.length >= 2)
    if (dupGroups.length === 0) return c.json({ ok: true, data: [] })

    // 対象便の停車地を一括取得し、各便の始発/終着サマリを組み立てる
    const dupTripIds = dupGroups.flatMap(([, arr]) => arr.map((t) => t.tripId))
    const stopRows = await db
      .select({
        tripId:      tripTimetable.tripId,
        stopSequence: tripTimetable.stopSequence,
        arrivalTime:  tripTimetable.arrivalTime,
        departureTime:tripTimetable.departureTime,
        stopName:  stops.stopName,
      })
      .from(tripTimetable)
      .leftJoin(stops, eq(stops.stopId, tripTimetable.stopId))
      .where(inArray(tripTimetable.tripId, dupTripIds))
      .orderBy(tripTimetable.tripId, tripTimetable.stopSequence)

    // tripId → 停車列（stopSequence 昇順）
    const stopsByTrip = new Map<number, typeof stopRows>()
    for (const s of stopRows) {
      if (!stopsByTrip.has(s.tripId)) stopsByTrip.set(s.tripId, [])
      stopsByTrip.get(s.tripId)!.push(s)
    }
    // サマリの組み立ては timetableImport に一本化（plan の候補表示と共用）
    const summarize = (tripId: number) => summarizeStops(stopsByTrip.get(tripId) ?? [])

    const data = dupGroups.map(([tripNo, arr]) => ({
      tripNo,
      trips: arr.map((t) => ({
        tripId:  t.tripId,
        tripType:t.tripType,
        lineId:   t.lineId,
        isActive: t.isActive,
        ...summarize(t.tripId),
      })),
    }))
    return c.json({ ok: true, data })
  } catch (e) {
    return serverError(c, e, '[timetable GET /duplicates]')
  }
})

// POST /api/timetable/merge — 分割された同一便名の2便を結合（mergeId を keepId に統合し削除）
timetableRouter.post('/merge', async (c) => {
  try {
    const body = await c.req.json<{ keepId: number; mergeId: number }>()
    const keepId  = Number(body.keepId)
    const mergeId = Number(body.mergeId)
    if (!keepId || !mergeId || keepId === mergeId) {
      return badRequest(c, '結合する2便（keepId・mergeId）を別々に指定してください')
    }
    const result = await db.transaction((tx) => mergeTrips(tx, keepId, mergeId))
    return c.json({ ok: true, data: result })
  } catch (e) {
    return serverError(c, e, '[timetable POST /merge]')
  }
})

// PUT /api/timetable/trips/:id/active — 在線表示 ON/OFF（inactivate）を切り替え
timetableRouter.put('/trips/:id/active', async (c) => {
  const tripId = Number(c.req.param('id'))
  if (isNaN(tripId)) return badRequest(c, 'IDが不正です')
  try {
    const body = await c.req.json<{ isActive: boolean }>()
    await db.update(trips).set({ isActive: !!body.isActive }).where(eq(trips.tripId, tripId))
    return c.json({ ok: true, data: { tripId, isActive: !!body.isActive } })
  } catch (e) {
    return serverError(c, e, '[timetable PUT /trips/:id/active]')
  }
})

// POST /api/timetable/trips — 便新規作成
timetableRouter.post('/trips', async (c) => {
  try {
    const body = await c.req.json<{
      tripNo:     string
      tripType?:  string
      lineId?:     number
      revisionId?: number
      serviceDate?:string
    }>()
    if (!body.tripNo?.trim()) {
      return c.json({ ok: false, error: { name: 'ValidationError', message: '便番号は必須です' } }, 400)
    }
    const [result] = await db.insert(trips).values({
      tripNo:    body.tripNo.trim(),
      tripType:  body.tripType?.trim() || null,
      lineId:     body.lineId     || null,
      revisionId: body.revisionId || null,
      serviceDate:body.serviceDate || null,
      isActive:   true,
    })
    return c.json({ ok: true, data: { tripId: insertIdOf(result) } }, 201)
  } catch (e) {
    return serverError(c, e, '[timetable POST /trips]')
  }
})

// GET /api/timetable/trips/:id — 時刻表詳細（停車地付き）
timetableRouter.get('/trips/:id', async (c) => {
  const tripId = Number(c.req.param('id'))
  if (isNaN(tripId)) return badRequest(c, 'IDが不正です')
  try {
    const [trip] = await db.select().from(trips).where(eq(trips.tripId, tripId)).limit(1)
    if (!trip) return notFound(c)
    const stopRows = await db
      .select({
        id:           tripTimetable.id,
        stopSequence: tripTimetable.stopSequence,
        arrivalTime:  tripTimetable.arrivalTime,
        arrivalDay:   tripTimetable.arrivalDay,
        departureTime:tripTimetable.departureTime,
        departureDay: tripTimetable.departureDay,
        stopType:     tripTimetable.stopType,
        lineStopId:tripTimetable.lineStopId,
        stopName:  stops.stopName,
        lat:          stops.stopLat,
        lon:          stops.stopLon,
      })
      .from(tripTimetable)
      // 停留所名・座標は trip_timetable.stop_id から直接引く。
      // line_stops 経由だと line_stop_id が NULL の行（線区未所属の駅）で
      // 停留所名が NULL になり、時刻表エディタで停留所名が空欄になっていた
      .leftJoin(stops, eq(stops.stopId, tripTimetable.stopId))
      .where(eq(tripTimetable.tripId, tripId))
      .orderBy(tripTimetable.stopSequence)
    return c.json({ ok: true, data: { trip, stops: stopRows } })
  } catch (e) {
    return serverError(c, e, '[timetable GET /trips/:id]')
  }
})

// PUT /api/timetable/trips/:id — 便番号・種別の編集
timetableRouter.put('/trips/:id', async (c) => {
  const tripId = Number(c.req.param('id'))
  if (isNaN(tripId)) return badRequest(c, 'IDが不正です')
  try {
    const body = await c.req.json<{
      tripNo?:   string
      tripType?: string | null
    }>()
    // tripNo が来た場合は必須（空文字は不可）。tripType は null 許容
    if (body.tripNo !== undefined && !body.tripNo.trim()) {
      return badRequest(c, '便番号は必須です')
    }
    await db.update(trips).set({
      ...(body.tripNo   !== undefined && { tripNo:   body.tripNo.trim() }),
      ...(body.tripType !== undefined && { tripType: body.tripType?.trim() || null }),
    }).where(eq(trips.tripId, tripId))
    return c.json({ ok: true })
  } catch (e) {
    return serverError(c, e, '[timetable PUT /trips/:id]')
  }
})

// DELETE /api/timetable/trips/:id — 便削除
timetableRouter.delete('/trips/:id', async (c) => {
  const tripId = Number(c.req.param('id'))
  if (isNaN(tripId)) return badRequest(c, 'IDが不正です')
  try {
    // 時刻表と便本体を原子的に削除（途中失敗で孤児化させない）
    await db.transaction(async (tx) => {
      await tx.delete(tripTimetable).where(eq(tripTimetable.tripId, tripId))
      await tx.delete(trips).where(eq(trips.tripId, tripId))
    })
    return c.json({ ok: true })
  } catch (e) {
    return serverError(c, e, '[timetable DELETE /trips/:id]')
  }
})

// 始発日からの日数(day)。0=始発日。日跨ぎ便で 0 に落ちると絶対秒が狂い停車順が壊れるため、
// 受け取った値は整数・0〜DAY_MAX の範囲であることを検証する（規則は timetableImport に一本化）
function normalizeDay(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return 0
  const n = Number(v)
  if (!Number.isInteger(n) || n < 0 || n > DAY_MAX) return null
  return n
}

/** TimetableError を 400 にマップする。それ以外は null を返して呼び出し側の serverError に委ねる */
function timetableError(c: Context, e: unknown): Response | null {
  if (e instanceof TimetableError) {
    return c.json({ ok: false, error: { name: e.name, message: e.message, details: e.details } }, 400)
  }
  return null
}

// POST /api/timetable/stops — 停車地を追加
timetableRouter.post('/stops', async (c) => {
  try {
    const body = await c.req.json<{
      tripId:       number
      lineStopId: number
      stopSequence:  number
      arrivalTime?:  string | null
      arrivalDay?:   number | null
      departureTime?:string | null
      departureDay?: number | null
      stopType?:     string
    }>()
    if (!body.tripId || !body.lineStopId) {
      return c.json({ ok: false, error: { name: 'ValidationError', message: 'tripId と lineStopId は必須です' } }, 400)
    }
    const arrivalDay   = normalizeDay(body.arrivalDay)
    const departureDay = normalizeDay(body.departureDay)
    if (arrivalDay === null || departureDay === null) {
      return c.json({ ok: false, error: { name: 'DayRangeError', message: `日数は 0〜${DAY_MAX} の整数で指定してください` } }, 400)
    }
    // line_stop_id から stop_id を解決して一緒に保存する。
    // 停留所名・座標は line_stops 経由ではなく trip_timetable.stop_id から直接引く
    // 実装（GET /trips/:id、/api/trips/positions）なので、ここで入れ損ねると
    // エディタで停留所名が「—」になり、座標も NULL で在線位置のアンカーにならない
    const [ls] = await db
      .select({ stopId: lineStops.stopId })
      .from(lineStops)
      .where(eq(lineStops.lineStopId, body.lineStopId))
      .limit(1)
    if (!ls) return badRequest(c, `lineStopId ${body.lineStopId} が存在しません`)

    const [result] = await db.insert(tripTimetable).values({
      tripId:       body.tripId,
      lineStopId: body.lineStopId,
      stopId:     ls.stopId,
      stopSequence:  body.stopSequence ?? 1,
      arrivalTime:   body.arrivalTime  || null,
      arrivalDay,
      departureTime: body.departureTime || null,
      departureDay,
      stopType:      body.stopType     || 'stop',
    })
    return c.json({ ok: true, data: { id: insertIdOf(result) } }, 201)
  } catch (e) {
    return serverError(c, e, '[timetable POST /stops]')
  }
})

// GET /api/timetable/trips/:id/gaps — 入力されているべきなのに欠落している駅を返す
// 返すのは駅の同定情報のみ。時刻・day・種別の推定値は返さない（PLAN.md §5）
timetableRouter.get('/trips/:id/gaps', async (c) => {
  const tripId = Number(c.req.param('id'))
  if (isNaN(tripId)) return badRequest(c, 'IDが不正です')
  try {
    const gaps = await detectGaps(db, tripId)
    return c.json({ ok: true, data: { tripId, gaps } })
  } catch (e) {
    return serverError(c, e, '[timetable GET /trips/:id/gaps]')
  }
})

// POST /api/timetable/stops/bulk — 入力枠に入力された駅をまとめて挿入する
// stopSequence は受け取らず、挿入後に絶対秒順で再採番する（PLAN.md §3.4）
timetableRouter.post('/stops/bulk', async (c) => {
  try {
    const body = await c.req.json<{
      tripId: number
      stops: {
        stopId: number
        lineStopId?: number | null
        arrivalTime?: string | null
        arrivalDay?: number | null
        departureTime?: string | null
        departureDay?: number | null
        stopType?: string
        afterStopId?: number | null
      }[]
    }>()
    if (!body?.tripId || !Array.isArray(body.stops)) {
      return badRequest(c, 'tripId と stops は必須です')
    }
    const result = await db.transaction((tx) => bulkInsertStops(tx, body.tripId, body.stops))
    return c.json({ ok: true, data: result })
  } catch (e) {
    return timetableError(c, e) ?? serverError(c, e, '[timetable POST /stops/bulk]')
  }
})

// PUT /api/timetable/stops/:id — 停車時刻を更新
timetableRouter.put('/stops/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (isNaN(id)) return badRequest(c, 'IDが不正です')
  try {
    const body = await c.req.json<{
      arrivalTime?:  string | null
      arrivalDay?:   number | null
      departureTime?:string | null
      departureDay?: number | null
      stopType?:     string
    }>()
    // day は指定された場合のみ更新（未指定の従来クライアントの値を 0 に落とさない）
    const arrivalDay   = body.arrivalDay   !== undefined ? normalizeDay(body.arrivalDay)   : undefined
    const departureDay = body.departureDay !== undefined ? normalizeDay(body.departureDay) : undefined
    if (arrivalDay === null || departureDay === null) {
      return c.json({ ok: false, error: { name: 'DayRangeError', message: `日数は 0〜${DAY_MAX} の整数で指定してください` } }, 400)
    }
    await db.update(tripTimetable).set({
      ...(body.arrivalTime   !== undefined && { arrivalTime:   body.arrivalTime }),
      ...(arrivalDay         !== undefined && { arrivalDay }),
      ...(body.departureTime !== undefined && { departureTime: body.departureTime }),
      ...(departureDay       !== undefined && { departureDay }),
      ...(body.stopType      !== undefined && { stopType:      body.stopType }),
    }).where(eq(tripTimetable.id, id))
    return c.json({ ok: true })
  } catch (e) {
    return serverError(c, e, '[timetable PUT /stops/:id]')
  }
})

// DELETE /api/timetable/stops/:id — 停車地を削除
timetableRouter.delete('/stops/:id', async (c) => {
  const id = Number(c.req.param('id'))
  if (isNaN(id)) return badRequest(c, 'IDが不正です')
  try {
    await db.delete(tripTimetable).where(eq(tripTimetable.id, id))
    return c.json({ ok: true })
  } catch (e) {
    return serverError(c, e, '[timetable DELETE /stops/:id]')
  }
})
