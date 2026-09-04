// apps/api/scripts/bundle.ts — 取り込み済みデータを「静的配信用の1ファイル」にまとめる
//
//   pnpm --filter @sendai/api bundle
//
// 出力: apps/web/public/data/bundle.json
//
// このアプリの走行位置はリアルタイム入力に依存しない純関数なので、
// サーバを置かずに**このファイルをブラウザへ配って、ブラウザ側で calcPositions を回せる**。
// そのため配信サイズが直接ユーザー体験に効く。以下の圧縮をかけている:
//   - 文字列を index 参照に置き換える（停留所・路線）
//   - 線形を Douglas-Peucker で簡約する（1m。カーブの形は保つ）
//   - 時刻は「始発からの経過分」の差分にする（日跨ぎは 1440 を超える値で表現）
import fs from 'node:fs'
import path from 'node:path'
import { haversineMeters } from '@sendai/core'
import { REPO_ROOT as SUBWAY_ROOT, BUILD_DIR as SUBWAY_BUILD } from './subway/sources'
import { BUILD_DIR as BUS_BUILD } from './campusbus/sources'
import { BUILD_DIR as CAL_BUILD } from './calendar/sources'

/**
 * 線形の簡約の許容誤差（m）。
 * 出典のポリラインは 2m 間隔などかなり冗長なので間引くが、
 * **強めに間引くとカーブが角張って「線形をなぞらない」見た目になる**（5m だと東西線が 7,171→85点）。
 * バンドル全体でも gzip 数十KB に収まるので、曲がりを保てる 1m を採る。
 */
const SIMPLIFY_TOLERANCE_M = 1

const OUT_DIR = path.join(SUBWAY_ROOT, 'apps', 'web', 'public', 'data')

interface SrcLine { lineCode: string; lineName: string; lineColor: string; coords: [number, number][] }
interface SrcStop { stopCode: string; stopName: string; lat: number; lon: number }
interface SrcStopTime { stopCode: string; stopSequence: number; time: string; day: number; stopType: string }
interface SrcTrip {
  tripNo: string
  lineCode: string
  dayType: string
  tripType?: string
  /** 便の表示名（キャンパスバスのみ）。臨時便は本便の路線に相乗りするので別に持つ */
  serviceName?: string
  /** 臨時増便か（キャンパスバスのみ） */
  isExtra?: boolean
  stops: SrcStopTime[]
}
/** subway.json は line_stops を stops に持ち、campusbus.json は別配列に持つ */
interface SrcBuilt {
  lines: SrcLine[]
  stops: (SrcStop & { lineCode?: string; stopOrder?: number; positionOnLine?: number })[]
  lineStops?: { lineCode: string; stopCode: string; stopOrder: number; positionOnLine: number }[]
  trips: SrcTrip[]
}

/** 停車種別の圧縮表現 */
const STOP_TYPE_CODE: Record<string, number> = { stop: 0, origin: 1, terminal: 2, pass: 3 }

/**
 * Douglas-Peucker で線形を間引く。
 * 緯度経度をメートルに近似してから距離を測る（この緯度・この距離では十分）。
 */
function simplify(pts: [number, number][], tolM: number): [number, number][] {
  if (pts.length < 3) return pts
  const mx = 111320 * Math.cos((pts[0][0] * Math.PI) / 180)
  const my = 110540
  const P = pts.map(([la, lo]) => [lo * mx, la * my] as [number, number])
  const keep = new Array(pts.length).fill(false)
  keep[0] = keep[pts.length - 1] = true
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop() as [number, number]
    const [ax, ay] = P[a], [bx, by] = P[b]
    const dx = bx - ax, dy = by - ay
    const len2 = dx * dx + dy * dy || 1
    let mi = -1, md = 0
    for (let i = a + 1; i < b; i++) {
      const [px, py] = P[i]
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
      if (d > md) { md = d; mi = i }
    }
    if (md > tolM && mi > 0) { keep[mi] = true; stack.push([a, mi], [mi, b]) }
  }
  return pts.filter((_, i) => keep[i])
}

function readBuilt(dir: string, file: string, label: string): SrcBuilt {
  const p = path.join(dir, file)
  if (!fs.existsSync(p)) throw new Error(`${p} がありません。先に ${label}:build を実行してください`)
  return JSON.parse(fs.readFileSync(p, 'utf-8'))
}

function toMinutes(time: string, day: number): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + day * 1440
}

function main(): void {
  const subway = readBuilt(SUBWAY_BUILD, 'subway.json', 'subway')
  const bus = readBuilt(BUS_BUILD, 'campusbus.json', 'campusbus')

  // 運行日カレンダー（祝日・大学の運休期間）。曜日だけでは運行日が決まらないので同梱する
  const calPath = path.join(CAL_BUILD, 'calendar.json')
  if (!fs.existsSync(calPath)) {
    throw new Error(`${calPath} がありません。先に calendar:build を実行してください`)
  }
  const calendar = JSON.parse(fs.readFileSync(calPath, 'utf-8')) as {
    holidays: string[]
    campus: { closedRanges: [string, string][]; openOnHolidays: string[] }
  }

  // --- 停留所（同じ stop_code は1つに統合。地下鉄とバスで重複は無いが念のため） ---
  const stopIdx = new Map<string, number>()
  const stops: [string, string, number, number][] = []
  for (const src of [subway, bus]) {
    for (const s of src.stops) {
      if (stopIdx.has(s.stopCode)) continue
      stopIdx.set(s.stopCode, stops.length)
      stops.push([s.stopCode, s.stopName, +s.lat.toFixed(6), +s.lon.toFixed(6)])
    }
  }

  // --- 路線と線形 ---
  const lineIdx = new Map<string, number>()
  const lines: [string, string, string, [number, number][]][] = []
  let rawPts = 0, keptPts = 0
  for (const src of [subway, bus]) {
    for (const l of src.lines) {
      if (lineIdx.has(l.lineCode)) continue
      const simplified = simplify(l.coords, SIMPLIFY_TOLERANCE_M)
      rawPts += l.coords.length
      keptPts += simplified.length
      lineIdx.set(l.lineCode, lines.length)
      lines.push([
        l.lineCode, l.lineName, l.lineColor,
        // 座標は6桁（約0.11m）。5桁だと丸めの誤差が簡約の許容誤差と同じ桁になり、線が角張る
        simplified.map(([la, lo]) => [+la.toFixed(6), +lo.toFixed(6)] as [number, number]),
      ])
    }
  }

  // --- 路線上の停留所（線上位置） ---
  const ls: [number, number, number, number][] = []
  for (const src of [subway, bus]) {
    const rows = src.lineStops ?? src.stops
      .filter((s) => s.lineCode != null && s.positionOnLine != null)
      .map((s) => ({
        lineCode: s.lineCode as string,
        stopCode: s.stopCode,
        stopOrder: s.stopOrder as number,
        positionOnLine: s.positionOnLine as number,
      }))
    for (const r of rows) {
      const li = lineIdx.get(r.lineCode), si = stopIdx.get(r.stopCode)
      if (li == null || si == null) throw new Error(`line_stops の参照が壊れています: ${r.lineCode}/${r.stopCode}`)
      ls.push([li, si, r.stopOrder, +r.positionOnLine.toFixed(6)])
    }
  }

  // --- 便 ---
  // [tripNo, lineIdx, tripType, dayType, 始発の分, [[stopIdx, 経過分, 種別], ...], 臨時か, 便の表示名]
  // 表示名は路線名と同じなら空文字（臨時便だけが別名を持つ）
  const trips: [string, number, string, string, number, [number, number, number][], number, string][] = []
  for (const [src, defaultType] of [[subway, 'subway'], [bus, 'campus_bus']] as const) {
    for (const t of src.trips) {
      const li = lineIdx.get(t.lineCode)
      if (li == null) throw new Error(`便 ${t.tripNo} の路線 ${t.lineCode} がありません`)
      const base = toMinutes(t.stops[0].time, t.stops[0].day)
      const seq = t.stops.map((s): [number, number, number] => {
        const si = stopIdx.get(s.stopCode)
        if (si == null) throw new Error(`便 ${t.tripNo} の停留所 ${s.stopCode} がありません`)
        return [si, toMinutes(s.time, s.day) - base, STOP_TYPE_CODE[s.stopType] ?? 0]
      })
      const lineName = lines[li][1]
      trips.push([
        t.tripNo, li, t.tripType ?? defaultType, t.dayType, base, seq,
        t.isExtra ? 1 : 0,
        t.serviceName && t.serviceName !== lineName ? t.serviceName : '',
      ])
    }
  }

  const bundle = {
    generatedAt: new Date().toISOString(),
    attribution: '路線・停留所: 仙台市オープンデータ (CC BY 4.0) / 東北大学 キャンパスバス運行区間 / 国民の祝日: 内閣府',
    stops, lines, ls, trips,
    // campus は判定に要る2つだけ載せる（原本の注記は配信サイズの無駄）
    calendar: {
      holidays: calendar.holidays,
      campus: {
        closedRanges: calendar.campus.closedRanges,
        openOnHolidays: calendar.campus.openOnHolidays,
      },
    },
  }

  fs.mkdirSync(OUT_DIR, { recursive: true })
  const out = path.join(OUT_DIR, 'bundle.json')
  const json = JSON.stringify(bundle)
  fs.writeFileSync(out, json)

  const stopTimes = trips.reduce((a, t) => a + t[5].length, 0)
  console.log(`停留所 ${stops.length} / 路線 ${lines.length} / 便 ${trips.length} / 停車 ${stopTimes}`)
  console.log(`線形   ${rawPts}点 → ${keptPts}点（${SIMPLIFY_TOLERANCE_M}m 簡約）`)
  console.log(`祝日   ${calendar.holidays.length}件（運休期間 ${calendar.campus.closedRanges.length} / 特例運行 ${calendar.campus.openOnHolidays.length}）`)
  console.log(`出力   ${out}  ${(json.length / 1024).toFixed(0)}KB`)
}

main()
