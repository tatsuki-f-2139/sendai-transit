// apps/api/scripts/subway/verify.ts — 取り込んだ地下鉄データで在線計算が成立するかを検査する
//
//   pnpm --filter @sendai/api subway:verify
//
// **DB を使わない。**build.ts が出した data/subway/build/subway.json を
// timetableSnapshot と同じ形（TimetableStop[]）に組み直し、
// services/tripPosition.calcPositions をそのまま走らせて結果を検算する。
// DB へ流す前に「地図に何が出るか」を確かめられる。
import fs from 'node:fs'
import path from 'node:path'
import type { TimetableStop } from '@sendai/types'
import { calcPositions, projectOntoLine, runsOn, haversineMeters, createCalendar } from '@sendai/core'
import { BUILD_DIR } from './sources'
import { BUILD_DIR as CAL_BUILD } from '../calendar/sources'

/** 在線位置が線形から離れてよい上限。補間が線形に乗っていれば 0 に近い */
const MAX_OFF_LINE_M = 50

interface BuiltStop {
  stopCode: string
  stopName: string
  lat: number
  lon: number
  lineCode: string
  stopOrder: number
  positionOnLine: number
}
interface BuiltTrip {
  tripNo: string
  lineCode: string
  dayType: string
  stops: { stopCode: string; stopSequence: number; time: string; day: number; stopType: string }[]
}
interface Built {
  lines: { lineCode: string; lineName: string; coords: [number, number][] }[]
  stops: BuiltStop[]
  trips: BuiltTrip[]
}

/** 検査する時刻（JST の HH:MM）。始発前・朝ラッシュ・昼・終電後をひと通り見る */
const PROBE_TIMES = ['04:30', '07:45', '12:00', '18:30', '23:50', '00:05']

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
  const jsonPath = path.join(BUILD_DIR, 'subway.json')
  if (!fs.existsSync(jsonPath)) {
    throw new Error(`${jsonPath} がありません。先に subway:build を実行してください`)
  }
  const b: Built = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'))

  // line_code → 疑似 line_id（DB を使わないので連番を振る）
  const lineId = new Map(b.lines.map((l, i) => [l.lineCode, i + 1]))
  const lineGeo = new Map<number, [number, number][]>(
    b.lines.map((l) => [lineId.get(l.lineCode) as number, l.coords]),
  )
  const stopByCode = new Map(b.stops.map((s) => [s.stopCode, s]))

  // timetableSnapshot と同じ形に組み直す
  const trips = b.trips.map((t) => ({
    tripNo: t.tripNo,
    dayType: t.dayType,
    stops: t.stops.map((st): TimetableStop => {
      const s = stopByCode.get(st.stopCode)
      if (!s) throw new Error(`${t.tripNo}: 停留所 ${st.stopCode} がありません`)
      const lid = lineId.get(s.lineCode) as number
      return {
        stopSequence: st.stopSequence,
        lineStopId: null,
        stopId: null,
        stopName: s.stopName,
        lat: s.lat,
        lon: s.lon,
        positionOnLine: s.positionOnLine,
        lineId: lid,
        memberships: [{ lineId: lid, positionOnLine: s.positionOnLine }],
        arrivalTime: st.time,
        arrivalDay: st.day,
        departureTime: st.time,
        departureDay: st.day,
        stopType: st.stopType,
      }
    }),
  }))

  let worstOff = 0
  let failures = 0
  for (const probe of PROBE_TIMES) {
    const nowSec = toSec(probe)
    let running = 0
    let offLine = 0
    const perLine = new Map<string, number>()
    for (const t of trips) {
      for (const pos of calcPositions(t.stops, nowSec, lineGeo)) {
        if (pos.lat == null || pos.lon == null) continue
        // 平日/土休の振り分けは serviceCalendar が担う。ここでは両方を数えず、
        // 「今日」の区分に合う便だけを在線として数える（livePositions と同じ絞り方）
        if (!runsOn({ dayType: t.dayType, tripType: 'subway' }, pos.serviceDayOffset, calendar)) continue
        if (pos.status !== 'running' && pos.status !== 'approaching') continue
        running++
        perLine.set(t.tripNo[0], (perLine.get(t.tripNo[0]) ?? 0) + 1)

        // 補間座標が線形の上に乗っているか（乗っていなければ駅間直線化を疑う）
        const lid = pos.lastStop?.lineId ?? pos.nextStop?.lineId
        const coords = lid != null ? lineGeo.get(lid) : undefined
        if (coords) {
          const p = projectOntoLine(coords, pos.lat, pos.lon)
          if (p) {
            worstOff = Math.max(worstOff, p.dist)
            if (p.dist > MAX_OFF_LINE_M) offLine++
          }
        }
      }
    }
    const detail = [...perLine.entries()].sort().map(([k, v]) => `${k}=${v}`).join(' ')
    console.log(`${probe}  在線 ${String(running).padStart(3)} 便  ${detail}${offLine ? `  ⚠ 線形外 ${offLine}` : ''}`)
    if (offLine > 0) failures++
  }

  // 停留所そのものが線形に乗っているか（build 側の検査の再確認）
  const stopOff = b.stops.map((s) => {
    const coords = lineGeo.get(lineId.get(s.lineCode) as number)
    const p = coords ? projectOntoLine(coords, s.lat, s.lon) : null
    return p ? p.dist : Infinity
  })

  // 隣接停留所の距離が 0 の重複が無いか
  const dup = b.stops.filter((s, i, a) =>
    i > 0 && a[i - 1].lineCode === s.lineCode &&
    haversineMeters(a[i - 1].lat, a[i - 1].lon, s.lat, s.lon) < 1,
  )

  console.log(`停留所の線形からの最大乖離  ${Math.max(...stopOff).toFixed(1)}m`)
  console.log(`在線位置の線形からの最大乖離 ${worstOff.toFixed(1)}m`)
  console.log(`重複停留所                  ${dup.length}`)

  if (failures || dup.length) {
    console.error('検査に失敗しました')
    process.exit(1)
  }
  console.log('OK')
}

main()
