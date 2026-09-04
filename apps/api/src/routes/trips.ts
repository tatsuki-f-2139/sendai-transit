// apps/api/src/routes/trips.ts — 便（trip）一覧と在線位置
import { Hono } from 'hono'
import { db } from '../db/index'
import { trips } from '../db/schema'
import { getLivePositions } from '../services/livePositions'
import { serverError } from '../lib/errors'
import type { TripPosition, TripType } from '@sendai/types'

export const tripsRouter = new Hono()

// GET /api/trips — 便一覧
tripsRouter.get('/', async (c) => {
  try {
    const rows = await db
      .select({
        tripId: trips.tripId,
        tripNo: trips.tripNo,
        tripType: trips.tripType,
        lineId: trips.lineId,
        isActive: trips.isActive,
      })
      .from(trips)
    return c.json({ ok: true, data: rows })
  } catch (e) {
    return serverError(c, e, '[trips]')
  }
})

// GET /api/trips/positions — 全便の現在位置
tripsRouter.get('/positions', async (c) => {
  try {
    const live = await getLivePositions()
    const data: TripPosition[] = live
      .filter((i) => i.isActive)
      .map((i) => ({
        tripId: i.tripId,
        tripNo: i.tripNo,
        tripType: (i.tripType as TripType | null) ?? null,
        lineId: i.lineId,
        lineName: i.lineName,
        lat: i.lat,
        lon: i.lon,
        status: i.status,
        ratio: i.ratio ?? undefined,
        serviceDayOffset: i.serviceDayOffset,
        lastDepartedStop: i.from,
        nextArrivalStop: i.to,
        destination: i.destination,
        lastDepartedTime: i.fromTime,
        nextArrivalTime: i.toKind === 'arr' ? i.toTime : null,
        nextTime: i.toTime,
        nextTimeKind: i.toKind,
      }))
    return c.json({ ok: true, data })
  } catch (e) {
    return serverError(c, e, '[trips/positions]')
  }
})
