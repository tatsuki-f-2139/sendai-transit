// apps/api/src/routes/public.ts — 公開レイヤ（/api/public/v1 にマウント）
//
// **読み取り専用。書き込み系・編集系をここに生やしてはいけない。**
// 外部（自前の器・他サイト）から叩かれる前提のため、これが唯一の外部露出面になる。
// 表示に必要な値（day 換算・路線色）はすべてここで確定させ、受け取り側に演算をさせない。
import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { db } from '../db/index'
import { lines } from '../db/schema'
import { getAllLineCoords } from '../services/shapeCache'
import { getLivePositions } from '../services/livePositions'
import { serverError } from '../lib/errors'
import type { PublicTrip, PublicLine } from '@sendai/types'

export const publicRouter = new Hono()

/** 在線は数十秒で変わる */
const POSITIONS_CACHE_SEC = 30
/** 線形はほぼ変わらない */
const LINES_CACHE_SEC = 60 * 60

/** line_color 未設定路線のフォールバック */
const FALLBACK_LINE_COLOR = '#555555'

// GET /api/public/v1/lines — 路線ポリライン
publicRouter.get('/lines', async (c) => {
  try {
    const lineRows = await db
      .select({ lineId: lines.lineId, lineName: lines.lineName, lineColor: lines.lineColor })
      .from(lines)
      .where(eq(lines.isActive, true))
    const geo = await getAllLineCoords(db)

    const out: PublicLine[] = []
    lineRows.forEach((l) => {
      const coords = geo.get(l.lineId)
      if (!coords || coords.length < 2) return
      out.push({
        id: l.lineId,
        name: l.lineName,
        color: l.lineColor ?? FALLBACK_LINE_COLOR,
        coords,
      })
    })

    c.header('Cache-Control', `public, max-age=${LINES_CACHE_SEC}`)
    return c.json({ ok: true, lines: out })
  } catch (e) {
    return serverError(c, e, '[public/lines]')
  }
})

// GET /api/public/v1/positions — 在線位置
//
// 2層キャッシュで、同時ユーザーが増えても DB 負荷が増えないようにしている:
//   時刻表 JOIN … 10分（timetableSnapshot。編集しない限り変わらない＝一番重い部分）
//   位置計算    … キャッシュしない（now 依存。固定すると車両が飛び飛びに動く）
publicRouter.get('/positions', async (c) => {
  try {
    const live = await getLivePositions()
    const out: PublicTrip[] = live.filter((t) => t.isActive).map((t) => ({
      key: `${t.tripId}-${t.serviceDayOffset}`,
      no: t.tripNo,
      lat: t.lat,
      lon: t.lon,
      type: t.tripType,
      lineId: t.lineId,
      line: t.lineName,
      from: t.from,
      to: t.to,
      fromTime: t.fromTime,
      toTime: t.toTime,
      toKind: t.toKind,
      destination: t.destination,
      status: t.status,
    }))

    c.header('Cache-Control', `public, max-age=${POSITIONS_CACHE_SEC}`)
    return c.json({ ok: true, now: new Date().toISOString(), trips: out })
  } catch (e) {
    return serverError(c, e, '[public/positions]')
  }
})
