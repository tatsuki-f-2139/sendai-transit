// apps/web/lib/bundle.ts — 静的配信バンドルの読み込みと、ブラウザ側の在線計算
//
// このアプリの走行位置はリアルタイム入力に依存しない純関数なので、API を呼ばずに
// **バンドル1ファイルを読んでブラウザで calcPositions を回す**だけで地図が成立する。
// 計算は @sendai/core（API と同じコード）を使うので、サーバ版と結果が一致する。
import type { Line, TimetableStop, TripPosition, TripType } from '@sendai/types'
import { calcPositions, nowSeconds, runsOn } from '@sendai/core'

// -------------------------
// バンドルの生表現（apps/api/scripts/bundle.ts と 1:1）
// -------------------------

/** [stop_code, 名称, lat, lon] */
type RawStop = [string, string, number, number]
/** [line_code, 路線名, 表示色, [[lat, lon], ...]] */
type RawLine = [string, string, string, [number, number][]]
/** [lineIdx, stopIdx, 並び順, 線上位置] */
type RawLineStop = [number, number, number, number]
/** [stopIdx, 始発からの経過分, 停車種別] */
type RawStopTime = [number, number, number]
/** [便名, lineIdx, 種別, 運行日区分, 始発の分, 停車列] */
type RawTrip = [string, number, string, string, number, RawStopTime[]]

interface RawBundle {
  generatedAt: string
  attribution: string
  stops: RawStop[]
  lines: RawLine[]
  ls: RawLineStop[]
  trips: RawTrip[]
}

const STOP_TYPES = ['stop', 'origin', 'terminal', 'pass'] as const

// -------------------------
// 展開後の形
// -------------------------

export interface BundleLine extends Line {
  coords: [number, number][]
}

interface BundleTrip {
  /** バンドル内の通し番号。DB の trip_id の代わりに、画面内で便を指すのに使う */
  tripId: number
  tripNo: string
  tripType: TripType | null
  dayType: string
  lineId: number
  lineName: string
  destination: string | null
  stops: TimetableStop[]
}

export interface Bundle {
  generatedAt: string
  attribution: string
  lines: BundleLine[]
  /** line_id → 線形座標。calcPositions に渡す */
  lineGeo: Map<number, [number, number][]>
  trips: BundleTrip[]
}

/** line_id は バンドル内の並び順 +1（DB を使わないので通し番号を振る） */
function lineIdOf(index: number): number {
  return index + 1
}

function decode(raw: RawBundle): Bundle {
  const lines: BundleLine[] = raw.lines.map(([code, name, color, coords], i) => ({
    lineId: lineIdOf(i),
    lineCode: code,
    lineName: name,
    lineColor: color,
    operator: null,
    isActive: true,
    coords,
  }))
  const lineGeo = new Map(lines.map((l) => [l.lineId, l.coords]))

  // (lineIdx, stopIdx) → 線上位置。停留所は複数の路線に属す（方向ごとに line を分けているため）
  const posOf = new Map<string, number>()
  const membershipsOf = new Map<number, { lineId: number; positionOnLine: number }[]>()
  for (const [li, si, , pos] of raw.ls) {
    posOf.set(`${li}:${si}`, pos)
    if (!membershipsOf.has(si)) membershipsOf.set(si, [])
    membershipsOf.get(si)!.push({ lineId: lineIdOf(li), positionOnLine: pos })
  }

  const trips: BundleTrip[] = raw.trips.map(([tripNo, li, tripType, dayType, base, seq], tripId) => {
    const lineId = lineIdOf(li)
    const stops: TimetableStop[] = seq.map(([si, delta, typeCode], k) => {
      const [, name, lat, lon] = raw.stops[si]
      const abs = base + delta
      const day = Math.floor(abs / 1440)
      const mins = abs - day * 1440
      const time = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}:00`
      const pos = posOf.get(`${li}:${si}`) ?? null
      return {
        stopSequence: k + 1,
        lineStopId: null,
        stopId: si,
        stopName: name,
        lat,
        lon,
        positionOnLine: pos,
        lineId,
        memberships: membershipsOf.get(si) ?? [],
        arrivalTime: time,
        arrivalDay: day,
        departureTime: time,
        departureDay: day,
        stopType: STOP_TYPES[typeCode] ?? 'stop',
      }
    })
    return {
      tripId,
      tripNo,
      tripType: (tripType as TripType) ?? null,
      dayType,
      lineId,
      lineName: raw.lines[li][1],
      destination: stops[stops.length - 1]?.stopName ?? null,
      stops,
    }
  })

  return { generatedAt: raw.generatedAt, attribution: raw.attribution, lines, lineGeo, trips }
}

// -------------------------
// 読み込み（1回だけ。以後は使い回す）
// -------------------------

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? ''
let cached: Promise<Bundle> | null = null

export function loadBundle(): Promise<Bundle> {
  if (!cached) {
    cached = fetch(`${BASE_PATH}/data/bundle.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`bundle.json HTTP ${r.status}`)
        return r.json() as Promise<RawBundle>
      })
      .then(decode)
      .catch((e) => { cached = null; throw e })
  }
  return cached
}

// -------------------------
// 在線計算
// -------------------------

/** 指定時刻（JST の 0時からの秒）で走っている便の位置を返す */
export function positionsAt(b: Bundle, nowSec: number): TripPosition[] {
  const out: TripPosition[] = []
  for (const t of b.trips) {
    for (const pos of calcPositions(t.stops, nowSec, b.lineGeo)) {
      if (pos.lat == null || pos.lon == null) continue
      // 平日／土休ダイヤの振り分けは、その走行インスタンスの始発日で判定する
      if (!runsOn(t.dayType, pos.serviceDayOffset)) continue
      out.push({
        tripId: t.tripId,
        tripNo: t.tripNo,
        tripType: t.tripType,
        lineId: pos.lastStop?.lineId ?? pos.nextStop?.lineId ?? t.lineId,
        lineName: t.lineName,
        lat: pos.lat,
        lon: pos.lon,
        status: pos.status,
        ratio: pos.ratio,
        serviceDayOffset: pos.serviceDayOffset,
        lastDepartedStop: pos.lastStop?.stopName ?? null,
        nextArrivalStop: pos.nextStop?.stopName ?? null,
        destination: t.destination,
        lastDepartedTime: pos.lastStop?.departureTime ?? null,
        nextArrivalTime: pos.nextTimeKind === 'arr' ? pos.nextTime ?? null : null,
        nextTime: pos.nextTime ?? null,
        nextTimeKind: pos.nextTimeKind ?? null,
      })
    }
  }
  return out
}

/** 現在時刻（JST）で計算する */
export function positionsNow(b: Bundle): TripPosition[] {
  return positionsAt(b, nowSeconds())
}

// -------------------------
// 時刻照会（サーバ版の /api/timetable/search と /trips/:id に相当）
// -------------------------

/** 便名の部分一致検索の候補1件 */
export interface SearchCandidate {
  tripId: number
  tripNo: string
  tripType: string | null
  lineId: number | null
  lineName: string | null
  isActive: boolean
  stopCount: number
  fromName: string | null
  toName: string | null
  fromTime: string | null
  toTime: string | null
}

/** 照会結果の停車1件 */
export interface LookupStop {
  id: number
  stopSequence: number
  stopName: string | null
  arrivalTime: string | null
  arrivalDay: number
  departureTime: string | null
  departureDay: number
  stopType: string | null
}

/** 便名の部分一致で候補を返す。大文字小文字は区別しない */
export function searchTrips(b: Bundle, q: string, limit = 30): SearchCandidate[] {
  const term = q.trim().toLowerCase()
  if (!term) return []
  const out: SearchCandidate[] = []
  for (const t of b.trips) {
    if (!t.tripNo.toLowerCase().includes(term)) continue
    const first = t.stops[0], last = t.stops[t.stops.length - 1]
    out.push({
      tripId: t.tripId,
      tripNo: t.tripNo,
      tripType: t.tripType,
      lineId: t.lineId,
      lineName: t.lineName,
      isActive: true,
      stopCount: t.stops.length,
      fromName: first?.stopName ?? null,
      toName: last?.stopName ?? null,
      fromTime: first?.departureTime ?? null,
      toTime: last?.arrivalTime ?? null,
    })
    if (out.length >= limit) break
  }
  return out
}

/** 1便の全停車を返す */
export function lookupStops(b: Bundle, tripId: number): LookupStop[] {
  const t = b.trips[tripId]
  if (!t) return []
  return t.stops.map((s, i) => ({
    id: i,
    stopSequence: s.stopSequence,
    stopName: s.stopName,
    arrivalTime: s.arrivalTime,
    arrivalDay: s.arrivalDay,
    departureTime: s.departureTime,
    departureDay: s.departureDay,
    stopType: s.stopType,
  }))
}
