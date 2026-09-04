// apps/api/src/services/timetableSnapshot.ts — 在線計算の入力（時刻表＋駅所属）のスナップショット
//
// /positions の応答時間の大半は、この時刻表の巨大 JOIN（便×全停車地）が占める。
// だが中身は**時刻表を編集しない限り変わらない**ため、10分 TTL の共有キャッシュに載せる。
//
// 位置計算（calcPositions）はここではやらない。あれは now に依存するので毎リクエスト走らせる
// （キャッシュすると車両が飛び飛びに動いて見える）。重いのは DB 側なので、これで十分速くなる。
import { eq } from 'drizzle-orm'
import { db } from '../db/index'
import { trips, tripTimetable, lineStops, stops, lines, timetableRevisions } from '../db/schema'
import { TtlCache } from '../lib/ttlCache'
import type { TimetableStop } from '@sendai/types'

/** 1便ぶんの時刻表 */
export interface SnapshotTrip {
  tripNo: string
  tripType: string | null
  /** 運行日区分。daily/weekday/saturday/holiday。在線計算が始発日の区分と突き合わせる */
  dayType: string | null
  lineId: number | null
  /** 地図の表示トグル */
  isActive: boolean
  stops: TimetableStop[]
}

export interface TimetableSnapshot {
  /** trip_id → 時刻表 */
  trips: Map<number, SnapshotTrip>
  /** line_id → 路線名 */
  lineNames: Map<number, string>
}

const TTL_MS = Number(process.env.TIMETABLE_SNAPSHOT_TTL_MS ?? 10 * 60 * 1000)

async function loadSnapshot(): Promise<TimetableSnapshot> {
  const rows = await db
    .select({
      tripId:        tripTimetable.tripId,
      tripNo:        trips.tripNo,
      tripType:      trips.tripType,
      dayType:        trips.dayType,
      lineId:         trips.lineId,
      isActive:       trips.isActive,
      revisionId:     trips.revisionId,
      revisionActive: timetableRevisions.isActive,
      stopSequence:   tripTimetable.stopSequence,
      arrivalTime:    tripTimetable.arrivalTime,
      arrivalDay:     tripTimetable.arrivalDay,
      departureTime:  tripTimetable.departureTime,
      departureDay:   tripTimetable.departureDay,
      stopType:       tripTimetable.stopType,
      stopName:    stops.stopName,
      lat:            stops.stopLat,
      lon:            stops.stopLon,
      positionOnLine: lineStops.positionOnLine,
      stopLineId:     lineStops.lineId,
      lineStopId:  tripTimetable.lineStopId,
      stopId:      tripTimetable.stopId,
    })
    .from(tripTimetable)
    .innerJoin(trips, eq(trips.tripId, tripTimetable.tripId))
    // 改正の表示ON/OFF（timetable_revisions.is_active）を読むため leftJoin
    .leftJoin(timetableRevisions, eq(timetableRevisions.revisionId, trips.revisionId))
    .leftJoin(lineStops, eq(lineStops.lineStopId, tripTimetable.lineStopId))
    // 停留所名・座標は trip_timetable.stop_id から直接引く（路線外停留所の座標が NULL になるのを避ける）
    .leftJoin(stops, eq(stops.stopId, tripTimetable.stopId))
    .where(eq(trips.isActive, true))
    .orderBy(tripTimetable.tripId, tripTimetable.stopSequence)

  const lineRows = await db
    .select({ lineId: lines.lineId, lineName: lines.lineName })
    .from(lines)
    .where(eq(lines.isActive, true))

  // 共有停留所対応: 停留所が属する全路線の登録位置
  const lsRows = await db
    .select({
      stopId: lineStops.stopId,
      lineId: lineStops.lineId,
      positionOnLine: lineStops.positionOnLine,
    })
    .from(lineStops)
  const membershipMap = new Map<number, { lineId: number; positionOnLine: number }[]>()
  for (const r of lsRows) {
    if (r.stopId == null || r.lineId == null || r.positionOnLine == null) continue
    if (!membershipMap.has(r.stopId)) membershipMap.set(r.stopId, [])
    membershipMap.get(r.stopId)!.push({ lineId: r.lineId, positionOnLine: r.positionOnLine })
  }

  const tripMap = new Map<number, SnapshotTrip>()
  for (const r of rows) {
    if (!tripMap.has(r.tripId)) {
      tripMap.set(r.tripId, {
        tripNo: r.tripNo,
        tripType: r.tripType ?? null,
        dayType: r.dayType ?? null,
        lineId: r.lineId ?? null,
        // 地図の表示: 便 is_active かつ（改正未所属 or 改正 is_active）
        isActive: !!r.isActive && (r.revisionId == null || !!r.revisionActive),
        stops: [],
      })
    }
    tripMap.get(r.tripId)!.stops.push({
      stopSequence: r.stopSequence,
      lineStopId: r.lineStopId ?? null,
      stopId: r.stopId ?? null,
      stopName: r.stopName ?? null,
      lat: r.lat ?? null,
      lon: r.lon ?? null,
      positionOnLine: r.positionOnLine ?? null,
      lineId: r.stopLineId ?? null,
      memberships: r.stopId != null ? (membershipMap.get(r.stopId) ?? []) : [],
      arrivalTime: r.arrivalTime ?? null,
      arrivalDay: r.arrivalDay ?? 0,
      departureTime: r.departureTime ?? null,
      departureDay: r.departureDay ?? 0,
      stopType: r.stopType ?? null,
    })
  }

  return {
    trips: tripMap,
    lineNames: new Map(lineRows.map((l) => [l.lineId, l.lineName])),
  }
}

const cache = new TtlCache<TimetableSnapshot>(loadSnapshot, {
  ttlMs: TTL_MS,
  label: 'timetableSnapshot',
})

/** 時刻表スナップショットを返す（10分 TTL の共有キャッシュ） */
export function getTimetableSnapshot(): Promise<TimetableSnapshot> {
  return cache.get()
}

/** 時刻表を編集したら呼ぶ（次のリクエストで読み直す） */
export function invalidateTimetableSnapshot(): void {
  cache.invalidate()
}

export function timetableSnapshotStats() {
  return { ttlMs: TTL_MS, ...cache.stats() }
}
