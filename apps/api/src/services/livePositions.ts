// apps/api/src/services/livePositions.ts — 在線位置の算出（共有）
//
// /api/trips/positions（Next.js マップ用）と /api/public/v1/positions（外部公開用）が
// この結果を各々のスキーマに map する。重い入力（時刻表 JOIN・線形）は共有キャッシュから
// 受け取り、位置計算だけ毎リクエスト走らせる。
import { calcPositions, nowSeconds, runsOn } from '@sendai/core'
import { getServiceCalendar } from './serviceCalendarData'
import { getAllLineCoords } from './shapeCache'
import { getTimetableSnapshot } from './timetableSnapshot'
import { db } from '../db/index'
import type { TripStatus } from '@sendai/types'

/** 算出済みの在線インスタンス（スキーマ非依存の内部表現） */
export interface LiveInstance {
  tripId: number
  serviceDayOffset: number
  tripNo: string
  tripType: string | null
  /** 地図の表示トグル */
  isActive: boolean
  /** 現在位置の路線 */
  lineId: number | null
  lineName: string | null
  lat: number
  lon: number
  from: string | null
  to: string | null
  /** 行先（時刻表の最終停車の停留所名） */
  destination: string | null
  fromTime: string | null
  toTime: string | null
  /** toTime の種別。'arr'=着 / 'pass'=通過 */
  toKind: 'arr' | 'pass' | null
  /** 区間内進捗 0.0〜1.0 */
  ratio: number | null
  status: TripStatus
}

/** 全便の現在位置を算出して返す。時刻表 10分 / 線形 1時間 のキャッシュに乗る */
export async function getLivePositions(): Promise<LiveInstance[]> {
  const nowSec = nowSeconds()
  const calendar = getServiceCalendar()
  const [snapshot, lineGeoMap] = await Promise.all([
    getTimetableSnapshot(),
    getAllLineCoords(db),
  ])

  const out: LiveInstance[] = []
  for (const [tripId, trip] of snapshot.trips) {
    for (const pos of calcPositions(trip.stops, nowSec, lineGeoMap)) {
      if (pos.lat == null || pos.lon == null) continue
      // 運行日の判定は「今日」ではなく便の始発日で行う
      // （日をまたぐ終電が始発日の区分を失って消えるのを防ぐ）。
      // 地下鉄は平日／土休、キャンパスバスは大学の運行日（祝日・夏季・年末年始は運休）
      if (!runsOn({ dayType: trip.dayType, tripType: trip.tripType }, pos.serviceDayOffset, calendar)) continue
      const curLineId = pos.lastStop?.lineId ?? pos.nextStop?.lineId ?? trip.lineId
      // 行先は時刻表の最終停車から取る（trips.destination_stop_id を引き直さずに済む）
      const destination = trip.stops[trip.stops.length - 1]?.stopName ?? null
      out.push({
        tripId,
        serviceDayOffset: pos.serviceDayOffset,
        tripNo: trip.tripNo,
        tripType: trip.tripType,
        isActive: trip.isActive,
        lineId: curLineId,
        lineName: curLineId != null ? (snapshot.lineNames.get(curLineId) ?? null) : null,
        lat: pos.lat,
        lon: pos.lon,
        from: pos.lastStop?.stopName ?? null,
        to: pos.nextStop?.stopName ?? null,
        destination,
        fromTime: pos.lastStop?.departureTime ?? null,
        toTime: pos.nextTime ?? null,
        toKind: pos.nextTimeKind ?? null,
        ratio: pos.ratio ?? null,
        status: pos.status,
      })
    }
  }
  return out
}
