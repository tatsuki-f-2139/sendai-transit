// apps/api/scripts/subway/build.ts — 原本(data/subway/raw) → 投入用 JSON + seed.sql
//
//   pnpm --filter @sendai/api subway:build
//
// **DB に触らない。**パース・線形結合・線上位置の射影・日跨ぎの解決までをここで済ませ、
// data/subway/build/ に中間 JSON と seed.sql を出す。DB が無くても検証できる。
//
// 時刻の解決は services/timetableImport.resolveTime に委ねる（規則を再実装しない）。
// 線上位置の射影は services/tripPosition.projectOntoLine を使う（Stella の snap と同一規則）。
import fs from 'node:fs'
import path from 'node:path'
import { projectOntoLine } from '../../src/services/tripPosition'
import { resolveTime, type TimeCursor } from '../../src/services/timetableImport'
import {
  RAW_DIR, BUILD_DIR, LINE_DEFS, TIMETABLE_SOURCES, OPERATOR, SOURCE_ATTRIBUTION,
  REVISION_CODE, REVISION_NAME, REVISION_VALID_FROM, GEO_SOURCES,
} from './sources'

/** 停留所が線形から離れてよい上限。これを超えたら線形と停留所の取り違えを疑う */
const MAX_SNAP_DIST_M = 300

/** 線形の断片を連結してよい端点間の距離の上限 */
const MAX_JOIN_GAP_M = 200

// -------------------------
// 原本の読み出し
// -------------------------

function readShiftJis(file: string): string {
  return new TextDecoder('shift_jis').decode(fs.readFileSync(path.join(RAW_DIR, file)))
}

function readUtf8(file: string): string {
  return fs.readFileSync(path.join(RAW_DIR, file), 'utf-8').replace(/^﻿/, '')
}

/** ダブルクォート対応の最小 CSV パーサ（改行を含むセルに対応） */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else cell += c
      continue
    }
    if (c === '"') { quoted = true; continue }
    if (c === ',') { row.push(cell); cell = ''; continue }
    if (c === '\r') continue
    if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue }
    cell += c
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((x) => x.trim() !== ''))
}

// -------------------------
// 線形（KML）
// -------------------------

/** coordinates の中身 "lon,lat[,alt] ..." を [lat, lon][] にする */
function parseCoordBlock(raw: string): [number, number][] {
  return raw.trim().split(/\s+/).map((p) => {
    const [lon, lat] = p.split(',').map(Number)
    return [lat, lon] as [number, number]
  })
}

/** KML の Placemark ごとに name と全 LineString の座標列を取り出す */
function parseKmlPlacemarks(kml: string): { name: string; parts: [number, number][][] }[] {
  const out: { name: string; parts: [number, number][][] }[] = []
  for (const pm of kml.split('<Placemark').slice(1)) {
    const body = pm.slice(0, pm.indexOf('</Placemark>'))
    // Placemark の中には更新日時の name も入るので、日付形式でないものを名前とみなす
    const name = [...body.matchAll(/<name>([^<]*)<\/name>/g)].map((m) => m[1].trim())
      .find((n) => !/^\d{4}\/\d{2}\/\d{2}/.test(n)) ?? ''
    const parts = [...body.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/g)]
      .map((m) => parseCoordBlock(m[1]))
      .filter((c) => c.length > 1)
    if (parts.length) out.push({ name, parts })
  }
  return out
}

/** 平面近似の2点間距離（メートル）。線形の断片が繋がるかの判定だけに使う */
function distM(a: [number, number], b: [number, number]): number {
  const mx = 111320 * Math.cos((a[0] * Math.PI) / 180)
  return Math.hypot((b[1] - a[1]) * mx, (b[0] - a[0]) * 110540)
}

/**
 * 複数に分かれた線形を端点でつないで1本にする。
 * 東西線は KML 上 2本（八木山動物公園→中間点 / 荒井→中間点）に割れており、
 * そのままだと座標列が途中で飛んで在線が直線ワープする。
 */
function joinParts(parts: [number, number][][], label: string): [number, number][] {
  if (parts.length === 1) return parts[0]
  const rest = parts.slice(1)
  let joined = [...parts[0]]
  while (rest.length) {
    const tail = joined[joined.length - 1]
    // 残りのうち、どちらかの端点が現在の終端に最も近いものを継ぐ
    let best = { idx: -1, rev: false, d: Infinity }
    rest.forEach((p, idx) => {
      const dHead = distM(tail, p[0])
      const dTail = distM(tail, p[p.length - 1])
      if (dHead < best.d) best = { idx, rev: false, d: dHead }
      if (dTail < best.d) best = { idx, rev: true, d: dTail }
    })
    if (best.d > MAX_JOIN_GAP_M) {
      throw new Error(`${label}: 線形の断片が ${best.d.toFixed(0)}m 離れていて連結できません`)
    }
    const seg = rest.splice(best.idx, 1)[0]
    const ordered = best.rev ? [...seg].reverse() : seg
    joined = joined.concat(ordered.slice(1)) // 重複する接続点を落とす
  }
  return joined
}

// -------------------------
// 中間表現
// -------------------------

interface BuiltStop {
  stopCode: string
  stopName: string
  lat: number
  lon: number
  groupCode: string | null
  lineCode: string
  stopOrder: number
  positionOnLine: number
  distanceToLineM: number
}

interface BuiltStopTime {
  stopCode: string
  stopSequence: number
  time: string
  day: number
  stopType: 'origin' | 'stop' | 'terminal'
}

interface BuiltTrip {
  tripNo: string
  lineCode: string
  dayType: string
  originStopCode: string
  destinationStopCode: string
  stops: BuiltStopTime[]
}

interface BuiltLine {
  lineCode: string
  lineName: string
  lineColor: string
  operator: string
  coords: [number, number][]
}

interface Built {
  revision: { code: string; name: string; validFrom: string }
  lines: BuiltLine[]
  stops: BuiltStop[]
  trips: BuiltTrip[]
}

/** 駅CSVの「名称」を停留所名にする。末尾の「駅」と路線注記を落とす */
function normalizeStopName(raw: string): { name: string; lineHint: 'N' | 'T' | null } {
  const m = raw.match(/^(.*?)駅?(?:（(南北線|東西線)）)?$/)
  const name = (m?.[1] ?? raw).trim()
  const hint = m?.[2] === '南北線' ? 'N' : m?.[2] === '東西線' ? 'T' : null
  return { name, lineHint: hint }
}

// -------------------------
// ビルド本体
// -------------------------

function buildLines(): Map<string, [number, number][]> {
  const kml = readUtf8(GEO_SOURCES[0].file)
  const placemarks = parseKmlPlacemarks(kml)
  const shapes = new Map<string, [number, number][]>()
  for (const def of LINE_DEFS) {
    const pm = placemarks.find((p) => p.name === def.kmlName)
    if (!pm) throw new Error(`KML に "${def.kmlName}" の Placemark がありません`)
    shapes.set(def.lineCode, joinParts(pm.parts, def.lineName))
  }
  return shapes
}

/** 時刻表 CSV のヘッダが実際の停留所順。headStop が先頭に来る向きへ揃える */
function buildStopOrder(): Map<string, string[]> {
  const orderByLine = new Map<string, string[]>()
  for (const def of LINE_DEFS) {
    const src = TIMETABLE_SOURCES.find((s) => s.lineCode === def.lineCode)
    if (!src) throw new Error(`${def.lineName}: 時刻表の出典がありません`)
    const header = parseCsv(readShiftJis(src.file))[0]
    let names = header.slice(2).map((s) => s.trim())
    if (names[0] !== def.headStop) names = [...names].reverse()
    if (names[0] !== def.headStop) {
      throw new Error(`${def.lineName}: 停留所順の先頭が ${def.headStop} になりません（${names[0]}）`)
    }
    orderByLine.set(def.lineCode, names)
  }
  return orderByLine
}

function buildStops(
  shapes: Map<string, [number, number][]>,
  orderByLine: Map<string, string[]>,
): BuiltStop[] {
  const stopCsv = parseCsv(readUtf8(GEO_SOURCES[1].file))
  const head = stopCsv[0]
  const iName = head.indexOf('名称')
  const iLat = head.indexOf('緯度')
  const iLon = head.indexOf('経度')
  const rawStops = stopCsv.slice(1).map((r) => {
    const { name, lineHint } = normalizeStopName(r[iName])
    return { name, lineHint, lat: Number(r[iLat]), lon: Number(r[iLon]) }
  })

  const stops: BuiltStop[] = []
  for (const def of LINE_DEFS) {
    let coords = shapes.get(def.lineCode)
    const names = orderByLine.get(def.lineCode)
    if (!coords || !names) throw new Error(`${def.lineName}: 線形または停留所順がありません`)

    // 線形の向きを停留所順に合わせる。出典の KML は南北線が富沢→泉中央（停留所順と逆）で入っており、
    // 揃えないと position_on_line が stop_order と逆順になる（在線が逆走して見える）
    const posOf = (name: string): number => {
      const s = rawStops.find((x) => x.name === name && x.lineHint === def.lineCode)
        ?? rawStops.find((x) => x.name === name)
      if (!s) throw new Error(`${def.lineName}: 停留所CSV に "${name}" がありません`)
      const p = projectOntoLine(coords as [number, number][], s.lat, s.lon)
      if (!p) throw new Error(`${def.lineName}: 線形が不正で "${name}" を射影できません`)
      return p.pos
    }
    if (posOf(names[0]) > posOf(names[names.length - 1])) {
      coords = [...coords].reverse()
      shapes.set(def.lineCode, coords)
    }

    names.forEach((name, i) => {
      // 仙台駅は路線別に2レコードあるので、路線注記付きを優先して選ぶ
      const src = rawStops.find((s) => s.name === name && s.lineHint === def.lineCode)
        ?? rawStops.find((s) => s.name === name)
      if (!src) throw new Error(`${def.lineName}: 停留所CSV に "${name}" がありません`)
      const proj = projectOntoLine(coords, src.lat, src.lon)
      if (!proj) throw new Error(`${def.lineName}: 線形が不正で "${name}" を射影できません`)
      if (proj.dist > MAX_SNAP_DIST_M) {
        throw new Error(`${def.lineName} "${name}": 線形から ${proj.dist.toFixed(0)}m 離れています`)
      }
      stops.push({
        stopCode: `${def.codePrefix}${String(i + 1).padStart(2, '0')}`,
        stopName: name,
        lat: src.lat,
        lon: src.lon,
        // 同名の停留所が複数ある（仙台駅）ときだけ、同一駅であることを group_code で示す
        groupCode: rawStops.filter((s) => s.name === name).length > 1 ? name : null,
        lineCode: def.lineCode,
        stopOrder: i + 1,
        positionOnLine: proj.pos,
        distanceToLineM: proj.dist,
      })
    })
  }

  // 線形の向きの検証: stop_order と position_on_line が同順（単調増加）であること
  for (const def of LINE_DEFS) {
    const seq = stops.filter((s) => s.lineCode === def.lineCode).map((s) => s.positionOnLine)
    const rising = seq.every((v, i) => i === 0 || v > seq[i - 1])
    if (!rising) {
      throw new Error(`${def.lineName}: position_on_line が停留所順に増えていません（線形の向きを確認）`)
    }
  }
  return stops
}

function buildTrips(stops: BuiltStop[]): BuiltTrip[] {
  const codeOf = new Map(stops.map((s) => [`${s.lineCode}:${s.stopName}`, s.stopCode]))
  const trips: BuiltTrip[] = []
  for (const src of TIMETABLE_SOURCES) {
    const rows = parseCsv(readShiftJis(src.file))
    const header = rows[0].slice(2).map((s) => s.trim())
    rows.slice(1).forEach((r, n) => {
      const dest = r[0].trim()
      const times = r.slice(2)
      let cursor: TimeCursor | null = null
      const stopTimes: BuiltStopTime[] = []
      header.forEach((name, i) => {
        const raw = times[i]?.trim()
        if (!raw) return // 区間運転（現行の出典には無いが将来に備える）
        const code = codeOf.get(`${src.lineCode}:${name}`)
        if (!code) throw new Error(`${src.file}: 停留所 "${name}" を解決できません`)
        // 23:59 の次の 0:01 はここで day=1 に繰り上がる（規則は timetableImport が持つ）
        const t = resolveTime(raw, null, cursor, `${src.file} ${name}`)
        if (t.time == null || t.abs == null) return
        cursor = { abs: t.abs, day: t.day }
        stopTimes.push({
          stopCode: code,
          stopSequence: stopTimes.length + 1,
          time: t.time,
          day: t.day,
          stopType: 'stop',
        })
      })
      if (stopTimes.length < 2) throw new Error(`${src.file}: ${n + 2}行目の停車が足りません`)
      stopTimes[0].stopType = 'origin'
      stopTimes[stopTimes.length - 1].stopType = 'terminal'
      const destCode = codeOf.get(`${src.lineCode}:${dest}`)
      if (!destCode) throw new Error(`${src.file}: 行先 "${dest}" を解決できません`)
      trips.push({
        tripNo: `${src.lineCode}${src.dayType === 'weekday' ? 'W' : 'H'}${src.dir}${String(n + 1).padStart(3, '0')}`,
        lineCode: src.lineCode,
        dayType: src.dayType,
        originStopCode: stopTimes[0].stopCode,
        destinationStopCode: destCode,
        stops: stopTimes,
      })
    })
  }
  return trips
}

// -------------------------
// SQL の生成
// -------------------------

function q(v: string | null): string {
  if (v == null) return 'NULL'
  return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
}

/**
 * 冪等な投入 SQL を組み立てる。
 * 自然キー（line_code / stop_code / trip_no）で upsert し、路線上の並びと便の時刻は入れ直す。
 * 何度流しても同じ状態になる。
 */
function buildSql(b: Built): string {
  const out: string[] = []
  out.push('-- data/subway/build/seed.sql — 自動生成。手で編集しないこと')
  out.push('-- 生成元: apps/api/scripts/subway/build.ts')
  out.push(`-- 出典: ${SOURCE_ATTRIBUTION}`)
  out.push('SET NAMES utf8mb4;')
  out.push('START TRANSACTION;')

  out.push(`INSERT INTO timetable_revisions (revision_code, revision_name, valid_from, is_active)
VALUES (${q(b.revision.code)}, ${q(b.revision.name)}, ${q(b.revision.validFrom)}, 1)
ON DUPLICATE KEY UPDATE revision_name=VALUES(revision_name), valid_from=VALUES(valid_from);`)

  for (const l of b.lines) {
    out.push(`INSERT INTO \`lines\` (line_code, line_name, line_color, operator, is_active)
VALUES (${q(l.lineCode)}, ${q(l.lineName)}, ${q(l.lineColor)}, ${q(l.operator)}, 1)
ON DUPLICATE KEY UPDATE line_name=VALUES(line_name), line_color=VALUES(line_color), operator=VALUES(operator);`)
    // line_shapes は GeoJSON なので [lon, lat] 順に戻して入れる
    const geo = JSON.stringify({ type: 'LineString', coordinates: l.coords.map(([lat, lon]) => [lon, lat]) })
    out.push(`INSERT INTO line_shapes (line_id, geometry_json, geometry_type, coordinates_count, source_url, source_type, is_active)
SELECT line_id, ${q(geo)}, 'LineString', ${l.coords.length}, 'https://www2.wagmap.jp/sendaicity/', 'opendata', 1
FROM \`lines\` WHERE line_code=${q(l.lineCode)}
ON DUPLICATE KEY UPDATE geometry_json=VALUES(geometry_json), coordinates_count=VALUES(coordinates_count),
  geometry_type=VALUES(geometry_type), source_url=VALUES(source_url), source_type=VALUES(source_type);`)
  }

  for (const s of b.stops) {
    out.push(`INSERT INTO stops (stop_code, stop_name, stop_lat, stop_lon, group_code, is_active)
VALUES (${q(s.stopCode)}, ${q(s.stopName)}, ${s.lat}, ${s.lon}, ${q(s.groupCode)}, 1)
ON DUPLICATE KEY UPDATE stop_name=VALUES(stop_name), stop_lat=VALUES(stop_lat), stop_lon=VALUES(stop_lon), group_code=VALUES(group_code);`)
  }

  // line_stops に (line_id, stop_id) の一意キーが無いため、路線ごとに消して入れ直す
  for (const l of b.lines) {
    out.push(`DELETE ls FROM line_stops ls JOIN \`lines\` l ON l.line_id=ls.line_id WHERE l.line_code=${q(l.lineCode)};`)
  }
  for (const s of b.stops) {
    out.push(`INSERT INTO line_stops (line_id, stop_id, stop_order, position_on_line, distance_to_line_m)
SELECT l.line_id, st.stop_id, ${s.stopOrder}, ${s.positionOnLine.toFixed(9)}, ${s.distanceToLineM.toFixed(2)}
FROM \`lines\` l JOIN stops st ON st.stop_code=${q(s.stopCode)} WHERE l.line_code=${q(s.lineCode)};`)
  }

  for (const t of b.trips) {
    out.push(`INSERT INTO trips (revision_id, line_id, trip_no, trip_type, day_type, origin_stop_id, destination_stop_id, is_active)
SELECT r.revision_id, l.line_id, ${q(t.tripNo)}, 'subway', ${q(t.dayType)}, o.stop_id, d.stop_id, 1
FROM timetable_revisions r
  JOIN \`lines\` l ON l.line_code=${q(t.lineCode)}
  JOIN stops o ON o.stop_code=${q(t.originStopCode)}
  JOIN stops d ON d.stop_code=${q(t.destinationStopCode)}
WHERE r.revision_code=${q(b.revision.code)}
ON DUPLICATE KEY UPDATE line_id=VALUES(line_id), trip_type=VALUES(trip_type), day_type=VALUES(day_type),
  origin_stop_id=VALUES(origin_stop_id), destination_stop_id=VALUES(destination_stop_id), is_active=1;`)
    out.push(`DELETE tt FROM trip_timetable tt
JOIN trips t ON t.trip_id=tt.trip_id
JOIN timetable_revisions r ON r.revision_id=t.revision_id
WHERE r.revision_code=${q(b.revision.code)} AND t.trip_no=${q(t.tripNo)};`)
    // 停車は 1便まとめて1文で入れる。line_stop_id も入れて position_on_line を引けるようにする
    const rows = t.stops.map((s) =>
      `SELECT t.trip_id, ls.line_stop_id, st.stop_id, ${s.stopSequence}, ${q(s.time)}, ${s.day}, ${q(s.time)}, ${s.day}, ${q(s.stopType)}
FROM trips t JOIN timetable_revisions r ON r.revision_id=t.revision_id
  JOIN stops st ON st.stop_code=${q(s.stopCode)}
  JOIN \`lines\` l ON l.line_code=${q(t.lineCode)}
  JOIN line_stops ls ON ls.line_id=l.line_id AND ls.stop_id=st.stop_id
WHERE r.revision_code=${q(b.revision.code)} AND t.trip_no=${q(t.tripNo)}`,
    )
    out.push(`INSERT INTO trip_timetable (trip_id, line_stop_id, stop_id, stop_sequence, arrival_time, arrival_day, departure_time, departure_day, stop_type)\n${rows.join('\nUNION ALL\n')};`)
  }

  out.push('COMMIT;')
  return out.join('\n') + '\n'
}

// -------------------------
// main
// -------------------------

function main(): void {
  fs.mkdirSync(BUILD_DIR, { recursive: true })

  const shapes = buildLines()
  const orderByLine = buildStopOrder()
  const stops = buildStops(shapes, orderByLine)
  const trips = buildTrips(stops)

  const lines: BuiltLine[] = LINE_DEFS.map((d) => {
    const coords = shapes.get(d.lineCode)
    if (!coords) throw new Error(`${d.lineName}: 線形がありません`)
    return { lineCode: d.lineCode, lineName: d.lineName, lineColor: d.lineColor, operator: OPERATOR, coords }
  })

  const built: Built = {
    revision: { code: REVISION_CODE, name: REVISION_NAME, validFrom: REVISION_VALID_FROM },
    lines, stops, trips,
  }
  fs.writeFileSync(path.join(BUILD_DIR, 'subway.json'), JSON.stringify(built, null, 1))
  fs.writeFileSync(path.join(BUILD_DIR, 'seed.sql'), buildSql(built))

  const stopTimeCount = trips.reduce((a, t) => a + t.stops.length, 0)
  const crossing = trips.filter((t) => t.stops.some((s) => s.day > 0)).length
  console.log(`路線     ${lines.length}  ${lines.map((l) => `${l.lineName}=${l.coords.length}点`).join(' / ')}`)
  console.log(`停留所   ${stops.length}  最大乖離 ${Math.max(...stops.map((s) => s.distanceToLineM)).toFixed(0)}m`)
  console.log(`便       ${trips.length}  うち日跨ぎ ${crossing}`)
  console.log(`停車     ${stopTimeCount}`)
  console.log(`出力     ${BUILD_DIR}`)
}

main()
