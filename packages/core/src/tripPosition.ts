// apps/api/src/services/tripPosition.ts — 車両位置計算ロジック
// 型宣言は @sendai/types (packages/types/src/index.ts) に集約
import type { TimetableStop, TripStatus } from '@sendai/types'
import { haversineMeters } from './geo'

// -------------------------
// 時刻ユーティリティ
// -------------------------

/**
 * "HH:MM:SS" 形式の時刻文字列を深夜0時からの秒数に変換する
 * @param time "HH:MM:SS" または "HH:MM"、null/空文字の場合は null を返す
 * @returns 秒数 (例: "09:15:00" → 33300)、変換不能な場合は null
 */
export function parseTimeToSeconds(time: string | null): number | null {
  if (!time) return null
  const parts = time.split(':').map(Number)
  if (parts.length < 2 || parts.some(isNaN)) return null
  const [h, m, s = 0] = parts
  return h * 3600 + m * 60 + s
}

/**
 * 現在時刻を JST での深夜0時からの秒数として返す
 * @returns 0〜86399 の整数
 */
export function nowSeconds(): number {
  // toLocaleString を Date で再パースする方式は実行環境のパーサ依存で
  // Invalid Date になり得るため、formatToParts で時分秒を直接取り出す
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Tokyo',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(new Date())
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return get('hour') * 3600 + get('minute') * 60 + get('second')
}

/** JST の今日を YYYY-MM-DD で返す。遅延情報の dep_date と突き合わせるのに使う */
export function todayInJst(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** 2つの YYYY-MM-DD の日数差 (a - b)。dep_date から serviceDayOffset を求めるのに使う */
export function dayDiff(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)
  return Math.round(ms / 86_400_000)
}

// -------------------------
// 線形ユーティリティ
// -------------------------

/**
 * GeoJSON LineString の座標列上で、進捗率 progress (0.0〜1.0) に対応する座標を返す
 * @param coords [[lat, lon], ...] 形式の座標列
 * @param progress 0.0=起点、1.0=終点
 * @returns [lat, lon] または null（座標が空の場合）
 */
export function coordAtProgress(
  coords: [number, number][],
  progress: number,
): [number, number] | null {
  if (coords.length === 0) return null
  progress = Math.max(0, Math.min(1, progress))

  let totalDist = 0
  const cumDists: number[] = [0]
  for (let i = 0; i < coords.length - 1; i++) {
    totalDist += haversineMeters(
      coords[i][0], coords[i][1],
      coords[i + 1][0], coords[i + 1][1],
    )
    cumDists.push(totalDist)
  }
  if (totalDist < 0.1) return coords[0]

  const target = progress * totalDist
  for (let i = 0; i < cumDists.length - 1; i++) {
    if (target >= cumDists[i] && target <= cumDists[i + 1]) {
      const segDist = cumDists[i + 1] - cumDists[i]
      const t = segDist < 0.1 ? 0 : (target - cumDists[i]) / segDist
      return [
        coords[i][0] + t * (coords[i + 1][0] - coords[i][0]),
        coords[i][1] + t * (coords[i + 1][1] - coords[i][1]),
      ]
    }
  }
  return coords[coords.length - 1]
}

/**
 * 案γ: 駅の positionOnLine を利用して線形に沿った曲線補間を行う
 * @param progress 区間内での進捗率 (0.0〜1.0)
 * @param from 直前の停車地（positionOnLine が必要）
 * @param to 次の停車地（positionOnLine が必要）
 * @param lineCoords GeoJSON LineString の座標列
 * @returns 補間座標 [lat, lon]、または positionOnLine 未設定時は null
 */
export function interpolateOnLine(
  progress: number,
  from: TimetableStop,
  to: TimetableStop,
  lineCoords: [number, number][],
): [number, number] | null {
  if (from.positionOnLine == null || to.positionOnLine == null) return null
  const t = from.positionOnLine + progress * (to.positionOnLine - from.positionOnLine)
  return coordAtProgress(lineCoords, t)
}

/**
 * 線形に沿った進行方位を返す。現在位置と「少し先」の点を結ぶ向きを採る。
 * 区間の両端を結ぶ直線ではなくカーブに追従するので、矢印が道なりを向く。
 */
function headingOnLine(
  progress: number,
  from: TimetableStop,
  to: TimetableStop,
  lineCoords: [number, number][],
  here: [number, number],
): number | undefined {
  if (from.positionOnLine == null || to.positionOnLine == null) return undefined
  const t = from.positionOnLine + progress * (to.positionOnLine - from.positionOnLine)
  // 進行の向き（線形上で位置が増えるか減るか）に 20m 相当だけ先を見る
  const dir = to.positionOnLine >= from.positionOnLine ? 1 : -1
  const ahead = coordAtProgress(lineCoords, Math.max(0, Math.min(1, t + dir * LOOKAHEAD_RATIO)))
  if (!ahead) return undefined
  if (ahead[0] === here[0] && ahead[1] === here[1]) return undefined
  return bearingDeg(here, ahead)
}

/** 方位を取るために先読みする線上位置の割合。短すぎると座標が同一で方位が出ない */
const LOOKAHEAD_RATIO = 0.004

/**
 * 駅座標 (lat, lon) を線形 coords([lat,lon][]) へ垂線射影し、線上位置(0.0〜1.0)と乖離距離(m)を返す。
 * line_stops に positionOnLine が無い駅や、共有駅を別線区として扱う判定に使う。
 * @returns { pos, dist }、または coords が不正な場合は null
 */
export function projectOntoLine(
  coords: [number, number][],
  lat: number,
  lon: number,
): { pos: number; dist: number } | null {
  if (coords.length < 2) return null
  let total = 0
  const cum: number[] = [0]
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1])
    cum.push(total)
  }
  if (total < 0.1) return { pos: 0, dist: 0 }
  let best = { dist: Infinity, arc: 0 }
  for (let i = 1; i < coords.length; i++) {
    const p = coords[i - 1], q = coords[i] // [lat, lon]
    const lat0 = (p[0] * Math.PI) / 180
    const mx = 111320 * Math.cos(lat0), my = 110540
    const bx = (q[1] - p[1]) * mx, by = (q[0] - p[0]) * my
    const px = (lon - p[1]) * mx, py = (lat - p[0]) * my
    const len2 = bx * bx + by * by || 1
    const t = Math.max(0, Math.min(1, (px * bx + py * by) / len2))
    const d = Math.hypot(px - t * bx, py - t * by)
    if (d < best.dist) best = { dist: d, arc: cum[i - 1] + t * Math.sqrt(len2) }
  }
  return { pos: best.arc / total, dist: best.dist }
}

/**
 * 2点間の方位（度。0=北、時計回り）。
 * この距離・緯度では平面近似で十分（地図アイコンの向きにしか使わない）。
 */
export function bearingDeg(from: [number, number], to: [number, number]): number {
  const mx = 111320 * Math.cos((from[0] * Math.PI) / 180)
  const dx = (to[1] - from[1]) * mx
  const dy = (to[0] - from[0]) * 110540
  if (dx === 0 && dy === 0) return 0
  return (Math.atan2(dx, dy) * 180) / Math.PI
}

/**
 * 線形上の弧長位置 tFrom〜tTo（0〜1）の区間を切り出す。
 * 便を選んだときに「これから走る区間」だけを強調表示するのに使う。
 */
export function sliceLine(
  coords: [number, number][],
  tFrom: number,
  tTo: number,
): [number, number][] {
  if (coords.length < 2) return coords
  const a = Math.max(0, Math.min(1, Math.min(tFrom, tTo)))
  const b = Math.max(0, Math.min(1, Math.max(tFrom, tTo)))
  const cum: number[] = [0]
  let total = 0
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1])
    cum.push(total)
  }
  if (total <= 0) return coords
  const from = a * total, to = b * total
  const out: [number, number][] = []
  const head = coordAtProgress(coords, a)
  if (head) out.push(head)
  for (let i = 0; i < coords.length; i++) {
    if (cum[i] > from && cum[i] < to) out.push(coords[i])
  }
  const tail = coordAtProgress(coords, b)
  if (tail) out.push(tail)
  // 進行方向（tFrom → tTo）に並べ直す
  return tFrom <= tTo ? out : out.reverse()
}

// -------------------------
// 位置計算結果の型
// -------------------------

/** calcPosition の戻り値 */
export interface CalcPositionResult {
  lat: number | null
  lon: number | null
  status: TripStatus
  /** 区間内進捗率 (0.0〜1.0)。running 時のみ付与 */
  ratio?: number
  /** 直前に出発/停車中の駅（表示用） */
  lastStop?: TimetableStop | null
  /** 次に到着する駅（表示用） */
  nextStop?: TimetableStop | null
  /** 次駅の時刻（表示用）。着時刻が無い通過地は発時刻が入る */
  nextTime?: string | null
  /** nextTime の種別。'arr'=着 / 'pass'=通過。終点は常に 'arr' */
  nextTimeKind?: NextTimeKind
  /**
   * 進行方位（度。0=北、時計回り）。線形に沿って少し先の点との方位を採る。
   * 地図の矢印アイコンの向きに使う。線形が無く直線補間になった場合は
   * 前後の停留所を結ぶ向き。求まらなければ undefined
   */
  heading?: number
}

/** 次駅時刻の種別 */
export type NextTimeKind = 'arr' | 'pass' | null

/** 直前の停車地の stop_sequence。運用の担当区間を引くのに使う（dutyResolve） */
export function lastStopSeqOf(r: CalcPositionResult): number | null {
  return r.lastStop?.stopSequence ?? null
}

/** 走行インスタンス（日マタギで同一便が複数同時走行し得る） */
export interface PositionInstance extends CalcPositionResult {
  /** 始発日オフセット: 0=今日始発, 1=昨日始発, 2=一昨日始発 */
  serviceDayOffset: number
}

// -------------------------
// メイン計算関数
// -------------------------

/** 日跨ぎ正規化済みの停車地（arr/dep は始発日0時からの絶対秒） */
interface TimedStop {
  stop: TimetableStop
  arr: number | null
  dep: number | null
}

const DAY_SEC = 86_400

/**
 * 時刻表を始発日0時からの絶対秒に正規化する。
 * arrivalDay/departureDay（始発日からの日数）があればそれを使い、
 * 無い（すべて0の）データは従来どおり時刻の減少から日跨ぎを推定する。
 */
function normalizeStops(stops: TimetableStop[]): TimedStop[] {
  const hasDay = stops.some((s) => (s.arrivalDay ?? 0) > 0 || (s.departureDay ?? 0) > 0)
  let offset = 0
  let prev: number | null = null
  const abs = (t: number | null, day: number): number | null => {
    if (t == null) return null
    let v = hasDay ? t + day * DAY_SEC : t + offset
    if (prev != null && v < prev) {
      // day 情報が無いデータの日跨ぎ推定（day 有りでは通常発生しない）
      offset += DAY_SEC
      v += DAY_SEC
    }
    prev = v
    return v
  }
  const timed = stops
    .map((stop) => {
      const arr = abs(parseTimeToSeconds(stop.arrivalTime), stop.arrivalDay ?? 0)
      const dep = abs(parseTimeToSeconds(stop.departureTime), stop.departureDay ?? 0)
      return { stop, arr, dep }
    })
    .filter((t) => t.arr != null || t.dep != null)
  // day 情報を持つデータは絶対秒で並べ直す
  // （跨ぎ追記等で stop_sequence が時刻順でなくても位置計算が破綻しない防御）
  if (hasDay) timed.sort((a, b) => ((a.arr ?? a.dep)!) - ((b.arr ?? b.dep)!))
  return timed
}

/** 区間の線形座標を選ぶ: from/to が同一線区ならその線形（複数線区マタギ対応） */
function coordsForSegment(
  from: TimetableStop,
  to: TimetableStop,
  lineGeoMap: Map<number, [number, number][]> | null,
): [number, number][] | null {
  if (!lineGeoMap) return null
  if (from.lineId == null || from.lineId !== to.lineId) return null
  return lineGeoMap.get(from.lineId) ?? null
}

/** 停車地が線区にアンカーされているか（lineId と positionOnLine の両方を持つ） */
function isAnchored(t: TimedStop): boolean {
  return t.stop.lineId != null && t.stop.positionOnLine != null
}

/** 射影がこの距離(m)以内なら「その駅は当該線区上にある（共有駅含む）」とみなす */
const SHARED_STOP_MAX_M = 400

/**
 * 停車地の線区 L 上の位置と乖離を返す。優先順:
 * 1) 時刻表が参照する線区が L なら positionOnLine（乖離0）
 * 2) 共有駅として L に登録所属があれば その登録位置（乖離0）＝時刻を両路線に反映
 * 3) それ以外は駅座標を L へ射影（line_stops 未登録駅対応）
 */
function posDistOnLine(stop: TimetableStop, lineId: number, coords: [number, number][]): { pos: number; dist: number } | null {
  if (stop.lineId === lineId && stop.positionOnLine != null) return { pos: stop.positionOnLine, dist: 0 }
  const m = stop.memberships?.find((x) => x.lineId === lineId)
  if (m) return { pos: m.positionOnLine, dist: 0 }
  if (stop.lat == null || stop.lon == null) return null
  return projectOntoLine(coords, stop.lat, stop.lon)
}

/**
 * 駅時刻をまたいで線形に沿った位置を求める。欠落駅（line_stops 未登録）と
 * 共有駅（新鶴見信号場が武蔵野線/東海道線の両方に属す等）の双方に対応する。
 *
 * 候補線区 = { last の線区, next の線区, 前後最寄アンカーの線区 }。各候補 L について
 * last/next を「アンカー値 or 座標射影」で L 上に配置し、**両者が L に十分近い
 * (最大乖離 ≤ SHARED_STOP_MAX_M) 中で最小乖離**の L を採用して時刻按分する。
 * どの候補にも両端が乗らない（真の別線区マタギ）なら null（直線フォールバック）。
 *
 * 例1: 塩尻(アンカー)〜甲府(未登録)〜八王子(アンカー) → 甲府を射影して線形どおり。
 * 例2: 新座タ(武蔵野)→新鶴見(東海道参照だが武蔵野にも属す共有駅) → 武蔵野線で描画。
 * 例3: 手前のみアンカーで終端側が全て未登録でも、その線区へ射影して線形算出。
 */
function bridgeInterpolate(
  timed: TimedStop[],
  lastIdx: number,
  nextIdx: number,
  now: number,
  lineGeoMap: Map<number, [number, number][]> | null,
): [number, number] | null {
  if (!lineGeoMap || lastIdx < 0 || nextIdx < 0) return null
  const last = timed[lastIdx], next = timed[nextIdx]

  // 候補線区を集める（last/next 自身の線区・共有駅の全所属線区＋前後最寄アンカーの線区）
  const candidates = new Set<number>()
  if (last.stop.lineId != null) candidates.add(last.stop.lineId)
  if (next.stop.lineId != null) candidates.add(next.stop.lineId)
  for (const m of last.stop.memberships ?? []) candidates.add(m.lineId)
  for (const m of next.stop.memberships ?? []) candidates.add(m.lineId)
  for (let i = lastIdx; i >= 0; i--) { if (isAnchored(timed[i])) { candidates.add(timed[i].stop.lineId as number); break } }
  for (let i = nextIdx; i < timed.length; i++) { if (isAnchored(timed[i])) { candidates.add(timed[i].stop.lineId as number); break } }
  if (!candidates.size) return null

  const t0 = last.dep ?? last.arr
  const t1 = next.arr ?? next.dep
  if (t0 == null || t1 == null || t1 <= t0) return null
  const rt = Math.min(1, Math.max(0, (now - t0) / (t1 - t0)))

  // 各候補線区で last/next を配置し、両端が線区に十分近い中で最小乖離のものを採用
  let best: { score: number; coords: [number, number][]; posLast: number; posNext: number } | null = null
  for (const lineId of candidates) {
    const coords = lineGeoMap.get(lineId)
    if (!coords || coords.length < 2) continue
    const pl = posDistOnLine(last.stop, lineId, coords)
    const pn = posDistOnLine(next.stop, lineId, coords)
    if (!pl || !pn) continue
    const score = Math.max(pl.dist, pn.dist)
    if (score > SHARED_STOP_MAX_M) continue // 両端の一方が線区から外れる＝この線区は不適
    if (!best || score < best.score) best = { score, coords, posLast: pl.pos, posNext: pn.pos }
  }
  if (!best) return null
  return coordAtProgress(best.coords, best.posLast + rt * (best.posNext - best.posLast))
}

/** 正規化済み時刻表を基準時刻 now で評価する */
function evalAt(
  timed: TimedStop[],
  now: number,
  lineGeoMap: Map<number, [number, number][]> | null,
): CalcPositionResult {
  // 終着判定: 最後の駅に到着済みなら arrived（従来は前駅で departed のまま残り続けた）
  const terminal = timed[timed.length - 1]
  const termArr = terminal.arr ?? terminal.dep
  if (termArr != null && termArr <= now) {
    return { lat: terminal.stop.lat, lon: terminal.stop.lon, status: 'arrived', lastStop: terminal.stop, nextStop: null }
  }

  let last: TimedStop | null = null
  let next: TimedStop | null = null
  let lastIdx = -1
  let nextIdx = -1
  for (let i = 0; i < timed.length; i++) {
    const t = timed[i]
    // 停車中（到着済み・発車前）はその駅に静止表示
    if (t.arr != null && t.arr <= now && t.dep != null && t.dep > now) {
      return {
        lat: t.stop.lat, lon: t.stop.lon, status: 'running', ratio: 0,
        lastStop: t.stop, nextStop: timed[i + 1]?.stop ?? null,
      }
    }
    if (t.dep != null && t.dep <= now) {
      last = t
      lastIdx = i
      continue
    }
    if ((t.arr ?? t.dep)! > now) {
      next = t
      nextIdx = i
      break
    }
  }

  if (!last && next) {
    return { lat: next.stop.lat, lon: next.stop.lon, status: 'approaching', lastStop: null, nextStop: next.stop }
  }
  if (last && !next) {
    return { lat: last.stop.lat, lon: last.stop.lon, status: 'departed', lastStop: last.stop, nextStop: null }
  }
  if (last && next) {
    const t0 = last.dep ?? last.arr
    const t1 = next.arr ?? next.dep
    if (t0 == null || t1 == null) {
      return { lat: last.stop.lat, lon: last.stop.lon, status: 'unknown', lastStop: last.stop, nextStop: next.stop }
    }

    const total = Math.max(1, t1 - t0)
    const ratio = Math.min(1, Math.max(0, (now - t0) / total))

    // positionOnLine が両駅に設定され、かつ同一線区なら該当線形で補間
    const segCoords = coordsForSegment(last.stop, next.stop, lineGeoMap)
    if (segCoords && segCoords.length > 1) {
      const coord = interpolateOnLine(ratio, last.stop, next.stop, segCoords)
      if (coord) {
        return {
          lat: coord[0], lon: coord[1], status: 'running', ratio,
          lastStop: last.stop, nextStop: next.stop,
          heading: headingOnLine(ratio, last.stop, next.stop, segCoords, coord),
        }
      }
    }

    // last/next のどちらかが線区未所属（甲府・中津川など line_stops 未登録）で直接
    // アンカーできない場合、前後の「同一線区にアンカーされた停車地」をまたいで絶対時刻で
    // 按分し、欠落駅を通過しても線形に沿って配置する
    const bridged = bridgeInterpolate(timed, lastIdx, nextIdx, now, lineGeoMap)
    if (bridged) return { lat: bridged[0], lon: bridged[1], status: 'running', ratio, lastStop: last.stop, nextStop: next.stop }

    // フォールバック: 直線補間
    const { stop: a } = last
    const { stop: b } = next
    if (a.lat != null && a.lon != null && b.lat != null && b.lon != null) {
      return {
        lat: a.lat + (b.lat - a.lat) * ratio,
        lon: a.lon + (b.lon - a.lon) * ratio,
        status: 'running',
        ratio,
        lastStop: a, nextStop: b,
        heading: bearingDeg([a.lat, a.lon], [b.lat, b.lon]),
      }
    }
    return { lat: null, lon: null, status: 'no_data', lastStop: a, nextStop: b }
  }

  return { lat: null, lon: null, status: 'no_data', lastStop: null, nextStop: null }
}

/**
 * 次駅の表示時刻を解決する。着時刻を持たない駅は通過地なので発時刻を「通過」として出す。
 * ただし終点に通過は無いため、時刻が発しか無くても「着」として扱う。
 */
function withNextTime(r: CalcPositionResult, terminalStop: TimetableStop): CalcPositionResult {
  const next = r.nextStop
  if (!next) return r
  const nextTime = next.arrivalTime ?? next.departureTime ?? null
  if (nextTime == null) return { ...r, nextTime: null, nextTimeKind: null }
  const isArrival = next === terminalStop || next.arrivalTime != null
  return { ...r, nextTime, nextTimeKind: isArrival ? 'arr' : 'pass' }
}

/**
 * 1便の現在位置を時刻表と線形データから計算する
 *
 * @param stops 時刻順に並んだ停車地リスト
 * @param nowSec 現在時刻（深夜0時からの秒数）
 * @param lineGeoMap 線区ID → 線形座標。区間の両端が同一線区のときその線形で補間する
 * @returns 走行インスタンスの配列（日マタギで同一便が複数同時に返り得る）
 *
 * 始発日オフセット d=0..maxDay それぞれについて「今日が始発日+d日目」と解釈して
 * 評価する（評価時刻 = nowSec + d*86400）。日付をまたぐ便では
 * 「今日始発のインスタンス」と「昨日始発のインスタンス」が同時に走行する。
 */
export function calcPositions(
  stops: TimetableStop[],
  nowSec: number,
  lineGeoMap: Map<number, [number, number][]> | null,
  delaySec = 0,
  /**
   * 最低限ここまでの始発日オフセットを評価する。遅延情報が「一昨日発の走行」を
   * 指しているのに所定ダイヤが短くて生成されない、という取りこぼしを防ぐ。
   */
  minMaxDay = 0,
): PositionInstance[] {
  const timed = normalizeStops(stops)
  if (!timed.length) return [{ lat: null, lon: null, status: 'no_data', serviceDayOffset: 0 }]

  // 遅延はダイヤを書き換えず「評価時刻を遅延分だけ戻す」ことで表現する。
  // D分遅れの便の現在位置 = 所定ダイヤ上で D分前にいた位置。時刻文字列と day を
  // 触らずに済むため、§5 の日跨ぎ規則を再実装せずに反映できる。
  const evalNow = nowSec - delaySec

  const scheduledMaxDay =
    Math.ceil(((timed[timed.length - 1].arr ?? timed[timed.length - 1].dep ?? 0) + 1) / DAY_SEC) - 1
  // 遅延した便は所定より長く走り続ける。始発日オフセットの生成範囲を所定の
  // 日数だけで決めると、「一昨日発の便が大幅に遅れて今も走っている」インスタンスが
  // 作られず、遅延情報がどこにも紐づかなくなる。
  // 例: 3050 は 00:20発→18:25着で所定は1日に収まる(maxDay=0)。17時間37分遅れなら
  //     昨日発の走行が今日も続くので d=1 が要る。
  // 範囲外の d は evalAt が arrived を返すだけで push されないため、広げても害はない。
  const maxDay = Math.max(scheduledMaxDay + Math.ceil(delaySec / DAY_SEC), minMaxDay)
  const PREDEPART_SHOW_SEC = 5 * 60 // 始発地発車前は5分前から表示

  const terminalStop = timed[timed.length - 1].stop

  const out: PositionInstance[] = []
  for (let d = 0; d <= maxDay; d++) {
    const r = withNextTime(evalAt(timed, evalNow + d * DAY_SEC, lineGeoMap), terminalStop)
    if (r.status === 'running') {
      out.push({ ...r, serviceDayOffset: d })
    } else if (r.status === 'approaching' && d === 0) {
      // 始発地発車前: 発車5分前から表示（それより前は非表示）
      const firstDep = timed[0].dep ?? timed[0].arr ?? 0
      if (firstDep - evalNow <= PREDEPART_SHOW_SEC) out.push({ ...r, serviceDayOffset: d })
    }
    // arrived（終着後）/ departed / unknown / no_data は表示しない
  }

  // 表示対象が無ければ空配列（在線として一切表示しない）
  return out
}
