// apps/web/lib/bundle.ts — 静的配信バンドルの読み込みと、ブラウザ側の在線計算
//
// このアプリの走行位置はリアルタイム入力に依存しない純関数なので、API を呼ばずに
// **バンドル1ファイルを読んでブラウザで calcPositions を回す**だけで地図が成立する。
// 計算は @sendai/core（API と同じコード）を使うので、サーバ版と結果が一致する。
import type { Line, TimetableStop, TripPosition, TripType } from '@sendai/types'
import { calcPositions, nowSeconds, runsOn, sliceLine, createCalendar, type ServiceCalendar } from '@sendai/core'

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
/** [便名, lineIdx, 種別, 運行日区分, 始発の分, 停車列, 臨時か(0|1), 便の表示名] */
type RawTrip = [string, number, string, string, number, RawStopTime[], number?, string?]

interface RawBundle {
  generatedAt: string
  attribution: string
  stops: RawStop[]
  lines: RawLine[]
  ls: RawLineStop[]
  trips: RawTrip[]
  /** 運行日カレンダー（祝日・大学の運休期間）。曜日だけでは運行日が決まらない */
  calendar?: {
    holidays?: string[]
    campus?: { closedRanges?: [string, string][]; openOnHolidays?: string[] }
  }
}

const STOP_TYPES = ['stop', 'origin', 'terminal', 'pass'] as const

// -------------------------
// 展開後の形
// -------------------------

export interface BundleLine extends Line {
  coords: [number, number][]
}

export interface BundleStop {
  stopCode: string
  stopName: string
  lat: number
  lon: number
  /** この停留所が載っている路線（方向ごとに line を分けているので複数になる） */
  lineIds: number[]
}

export interface BundleTrip {
  /** バンドル内の通し番号。DB の trip_id の代わりに、画面内で便を指すのに使う */
  tripId: number
  tripNo: string
  tripType: TripType | null
  dayType: string
  lineId: number
  lineName: string
  /** 画面に出す系統名。臨時便は本便の路線に相乗りするので路線名と別（例「臨時便 川内⇄青葉山（青葉山行（朝））」） */
  serviceName: string
  /** 臨時増便か */
  isExtra: boolean
  destination: string | null
  stops: TimetableStop[]
}

export interface Bundle {
  generatedAt: string
  attribution: string
  /** 運行日カレンダー。祝日・大学の運休期間の判定に使う */
  calendar: ServiceCalendar
  lines: BundleLine[]
  stops: BundleStop[]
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

  const trips: BundleTrip[] = raw.trips.map(([tripNo, li, tripType, dayType, base, seq, extra, label], tripId) => {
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
      serviceName: label || raw.lines[li][1],
      isExtra: extra === 1,
      destination: stops[stops.length - 1]?.stopName ?? null,
      stops,
    }
  })

  const stops: BundleStop[] = raw.stops.map(([code, name, lat, lon], si) => ({
    stopCode: code,
    stopName: name,
    lat,
    lon,
    lineIds: (membershipsOf.get(si) ?? []).map((m) => m.lineId),
  }))

  return {
    generatedAt: raw.generatedAt,
    attribution: raw.attribution,
    calendar: createCalendar(raw.calendar ?? {}),
    lines, stops, lineGeo, trips,
  }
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
      // 運行日の判定はその走行インスタンスの始発日で行う。
      // 地下鉄は平日／土休、キャンパスバスは大学の運行日（祝日・夏季・年末年始で運休）
      if (!runsOn(t, pos.serviceDayOffset, b.calendar)) continue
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
        heading: pos.heading,
        isExtra: t.isExtra,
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

// -------------------------
// 表示ユーティリティ
// -------------------------

/** "HH:MM:SS" → "HH:MM"。画面では秒を出さない */
export function hhmm(time: string | null | undefined): string {
  if (!time) return '--:--'
  return time.slice(0, 5)
}

// -------------------------
// 選択した便の「これから走る区間」
// -------------------------

export interface RouteAheadStop {
  stopCode: string
  stopName: string
  lat: number
  lon: number
  /** 到着時刻 HH:MM */
  time: string
  /** 始発日からの日数（翌日にまたぐ停車の表示に使う） */
  day: number
  isTerminal: boolean
}

export interface RouteAhead {
  /** 現在位置から終点までの線形 */
  coords: [number, number][]
  /** これから停まる停留所（現在位置より先） */
  stops: RouteAheadStop[]
}

/**
 * 選んだ便の、現在位置から終点までの経路と残りの停車地を返す。
 * 経路は線形を弧長で切り出すので、道なりに沿ったポリラインになる。
 */
export function routeAhead(
  b: Bundle,
  tripId: number,
  serviceDayOffset: number,
  nowSec: number,
): RouteAhead | null {
  const t = b.trips[tripId]
  if (!t) return null
  const results = calcPositions(t.stops, nowSec, b.lineGeo)
  const pos = results.find((r) => r.serviceDayOffset === serviceDayOffset) ?? results[0]
  if (!pos || pos.lat == null || pos.lon == null) return null

  const nextSeq = pos.nextStop?.stopSequence ?? pos.lastStop?.stopSequence ?? 1
  const remaining = t.stops.filter((s) => s.stopSequence >= nextSeq)
  const last = t.stops[t.stops.length - 1]

  const coords = b.lineGeo.get(t.lineId)
  let path: [number, number][] = []
  if (coords) {
    // 走行中は現在位置から。**始発前（approaching）は lastStop が無い**ので始発停留所から引く。
    // ここで始点が決まらないと直線のフォールバックに落ち、経路が線形に沿わなくなる
    const tNow = pos.lastStop?.positionOnLine != null && pos.nextStop?.positionOnLine != null
      ? pos.lastStop.positionOnLine +
        (pos.ratio ?? 0) * (pos.nextStop.positionOnLine - pos.lastStop.positionOnLine)
      : (remaining[0]?.positionOnLine ?? t.stops[0]?.positionOnLine ?? null)
    const tEnd = last.positionOnLine
    if (tNow != null && tEnd != null) path = sliceLine(coords, tNow, tEnd)
  }
  if (path.length < 2) {
    // 線形が引けない便は停留所を直線で結ぶ（表示が消えるよりはよい）
    path = [[pos.lat, pos.lon], ...remaining
      .filter((s) => s.lat != null && s.lon != null)
      .map((s) => [s.lat as number, s.lon as number] as [number, number])]
  }

  return {
    coords: path,
    stops: remaining.map((s) => ({
      // stopId はバンドル内の停留所 index。地図側で突き合わせられるよう stop_code に直す
      stopCode: (s.stopId != null ? b.stops[s.stopId]?.stopCode : undefined) ?? '',
      stopName: s.stopName ?? '',
      lat: s.lat ?? 0,
      lon: s.lon ?? 0,
      time: hhmm(s.arrivalTime ?? s.departureTime),
      day: s.arrivalDay ?? 0,
      isTerminal: s.stopSequence === last.stopSequence,
    })),
  }
}

// -------------------------
// 停留所の時刻表
// -------------------------

export interface StopDeparture {
  tripNo: string
  lineName: string
  /** 画面に出す系統名（臨時便は本便と別名） */
  serviceName: string
  /** 臨時増便か */
  isExtra: boolean
  destination: string | null
  /**
   * 発時刻 HH:MM。終点は発が無いので**着時刻をここに入れる**
   * （時刻の列が空になるより、終点であることをバッジで示して時刻を出すほうが読める）
   */
  departure: string
  /** 始発日からの日数。翌日にかかる便の表示に使う */
  day: number
  /** 並べ替え用の絶対分（始発日0時から） */
  absMin: number
  isOrigin: boolean
  isTerminal: boolean
}

/**
 * 指定した停留所に停まる便を時刻順に返す。
 * **今日走る便だけ**（平日／土休ダイヤの両方を並べると同じ時刻に2本並んで読めない）。
 */
export function stopTimetable(b: Bundle, stopCode: string): StopDeparture[] {
  const stopIdx = b.stops.findIndex((s) => s.stopCode === stopCode)
  if (stopIdx < 0) return []
  const out: StopDeparture[] = []
  for (const t of b.trips) {
    if (!runsOn(t, 0, b.calendar)) continue
    for (const s of t.stops) {
      if (s.stopId !== stopIdx) continue
      const time = s.departureTime ?? s.arrivalTime ?? '00:00:00'
      const day = s.departureDay ?? s.arrivalDay ?? 0
      out.push({
        tripNo: t.tripNo,
        lineName: t.lineName,
        serviceName: t.serviceName,
        isExtra: t.isExtra,
        destination: t.destination,
        departure: hhmm(time),
        day,
        absMin: Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + day * 1440,
        isOrigin: s.stopType === 'origin',
        isTerminal: s.stopType === 'terminal',
      })
    }
  }
  return out.sort((a, b2) => a.absMin - b2.absMin)
}

// -------------------------
// 1便の時刻表（地図で選んだ便を、そのまま右パネルに出す）
// -------------------------

export interface TripStopTime {
  stopSequence: number
  stopName: string
  /** 発時刻 HH:MM。終点は発が無いので着時刻を入れる */
  departure: string
  /** 始発日からの日数 */
  day: number
  /** 始発日0時からの絶対分。通過済みかの判定に使う */
  absMin: number
  isOrigin: boolean
  isTerminal: boolean
}

export interface TripTimetable {
  tripNo: string
  lineName: string
  serviceName: string
  isExtra: boolean
  destination: string | null
  stops: TripStopTime[]
}

/** 便1本の全停車を返す */
export function tripTimetable(b: Bundle, tripId: number): TripTimetable | null {
  const t = b.trips[tripId]
  if (!t) return null
  return {
    tripNo: t.tripNo,
    lineName: t.lineName,
    serviceName: t.serviceName,
    isExtra: t.isExtra,
    destination: t.destination,
    stops: t.stops.map((s) => {
      const time = s.departureTime ?? s.arrivalTime ?? '00:00:00'
      const day = s.departureDay ?? s.arrivalDay ?? 0
      return {
        stopSequence: s.stopSequence,
        stopName: s.stopName ?? '—',
        departure: hhmm(time),
        day,
        absMin: Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + day * 1440,
        isOrigin: s.stopType === 'origin',
        isTerminal: s.stopType === 'terminal',
      }
    }),
  }
}
