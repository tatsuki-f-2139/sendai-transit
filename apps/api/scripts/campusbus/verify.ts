// apps/api/scripts/campusbus/verify.ts — 取り込んだキャンパスバスで在線計算が成立するかを検査する
//
//   pnpm --filter @sendai/api campusbus:verify
//
// **DB を使わない。**build.ts が出した data/campusbus/build/campusbus.json を
// timetableSnapshot と同じ形（TimetableStop[]）に組み直し、
// services/tripPosition.calcPositions をそのまま走らせて結果を検算する。
import fs from 'node:fs'
import path from 'node:path'
import type { TimetableStop } from '@sendai/types'
import { calcPositions, projectOntoLine, runsOn, createCalendar } from '@sendai/core'
import { BUILD_DIR } from './sources'
import { BUILD_DIR as CAL_BUILD } from '../calendar/sources'

/** 在線位置が線形から離れてよい上限。停留所自体の乖離（最大90m）より少し緩く見る */
const MAX_OFF_LINE_M = 120

interface Built {
  lines: { lineCode: string; lineName: string; coords: [number, number][] }[]
  stops: { stopCode: string; stopName: string; lat: number; lon: number }[]
  lineStops: { lineCode: string; stopCode: string; stopOrder: number; positionOnLine: number }[]
  trips: {
    tripNo: string
    lineCode: string
    dayType: string
    tripType: string
    stops: { stopCode: string; stopSequence: number; time: string; day: number; stopType: string }[]
  }[]
}

/** 検査する時刻（JST の HH:MM）。始発前・朝・昼・夕・深夜をひと通り見る */
const PROBE_TIMES = ['07:00', '08:30', '10:10', '13:00', '17:30', '19:30', '23:20']

function toSec(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 3600 + m * 60
}

/** 運行日カレンダー（祝日・大学の運休期間）。無ければ曜日だけの判定になる */
function loadCalendar() {
  const p = path.join(CAL_BUILD, 'calendar.json')
  if (!fs.existsSync(p)) throw new Error(`${p} がありません。先に calendar:build を実行してください`)
  return createCalendar(JSON.parse(fs.readFileSync(p, 'utf-8')))
}

function main(): void {
  const calendar = loadCalendar()
  const jsonPath = path.join(BUILD_DIR, 'campusbus.json')
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`${jsonPath} がありません。先に campusbus:build を実行してください`)
  }
  const b: Built = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'))

  // line_code → 疑似 line_id（DB を使わないので連番を振る）
  const lineId = new Map(b.lines.map((l, i) => [l.lineCode, i + 1]))
  const lineGeo = new Map<number, [number, number][]>(
    b.lines.map((l) => [lineId.get(l.lineCode) as number, l.coords]),
  )
  const stopByCode = new Map(b.stops.map((s) => [s.stopCode, s]))
  // (line_code, stop_code) → position_on_line
  const posOf = new Map(b.lineStops.map((ls) => [`${ls.lineCode}:${ls.stopCode}`, ls.positionOnLine]))

  const trips = b.trips.map((t) => {
    const lid = lineId.get(t.lineCode)
    if (lid == null) throw new Error(`${t.tripNo}: 路線 ${t.lineCode} がありません`)
    return {
      tripNo: t.tripNo,
      dayType: t.dayType,
      tripType: t.tripType,
      lineCode: t.lineCode,
      stops: t.stops.map((st): TimetableStop => {
        const s = stopByCode.get(st.stopCode)
        const pos = posOf.get(`${t.lineCode}:${st.stopCode}`)
        if (!s || pos == null) throw new Error(`${t.tripNo}: 停留所 ${st.stopCode} が路線に載っていません`)
        return {
          stopSequence: st.stopSequence,
          lineStopId: null,
          stopId: null,
          stopName: s.stopName,
          lat: s.lat,
          lon: s.lon,
          positionOnLine: pos,
          lineId: lid,
          memberships: [{ lineId: lid, positionOnLine: pos }],
          arrivalTime: st.time,
          arrivalDay: st.day,
          departureTime: st.time,
          departureDay: st.day,
          stopType: st.stopType,
        }
      }),
    }
  })

  let worstOff = 0
  let offLineTotal = 0
  for (const probe of PROBE_TIMES) {
    const nowSec = toSec(probe)
    let running = 0
    let offLine = 0
    const perRoute = new Map<string, number>()
    for (const t of trips) {
      for (const pos of calcPositions(t.stops, nowSec, lineGeo)) {
        if (pos.lat == null || pos.lon == null) continue
        if (!runsOn({ dayType: t.dayType, tripType: t.tripType }, pos.serviceDayOffset, calendar)) continue
        if (pos.status !== 'running' && pos.status !== 'approaching') continue
        running++
        const route = t.tripNo.split('-')[0]
        perRoute.set(route, (perRoute.get(route) ?? 0) + 1)

        const coords = lineGeo.get(lineId.get(t.lineCode) as number)
        if (coords) {
          const p = projectOntoLine(coords, pos.lat, pos.lon)
          if (p) {
            worstOff = Math.max(worstOff, p.dist)
            if (p.dist > MAX_OFF_LINE_M) offLine++
          }
        }
      }
    }
    offLineTotal += offLine
    const detail = [...perRoute.entries()].sort().map(([k, v]) => `${k}=${v}`).join(' ')
    console.log(`${probe}  在線 ${String(running).padStart(3)} 便  ${detail}${offLine ? `  ⚠ 線形外 ${offLine}` : ''}`)
  }

  // 便番号の重複がないか（系統-方向+便番号が一意であること）
  const nos = new Set<string>()
  const dup: string[] = []
  for (const t of b.trips) {
    if (nos.has(t.tripNo)) dup.push(t.tripNo)
    nos.add(t.tripNo)
  }

  console.log(`在線位置の線形からの最大乖離 ${worstOff.toFixed(1)}m`)
  console.log(`便番号の重複                ${dup.length}${dup.length ? ` (${dup.join(', ')})` : ''}`)

  if (offLineTotal || dup.length) {
    console.error('検査に失敗しました')
    process.exit(1)
  }
  console.log('OK')
}

main()
