// apps/api/scripts/campusbus/build.ts — 原本(data/campusbus/raw) → 投入用 JSON + seed.sql
//
//   pnpm --filter @sendai/api campusbus:build
//
// **DB に触らない。**経路 KML の解析・停留所の線上位置の射影・時刻の解決までをここで済ませ、
// data/campusbus/build/ に中間 JSON と seed.sql を出す。
//
// 時刻の解決は services/timetableImport.resolveTime に委ねる（規則を再実装しない）。
//
// ■ 方向ごとに line を作る理由
// 循環便・片平便は同じ停留所を1回の走行で2度通る（薬学部の周回、青葉山駅の折返し）。
// 1つの line に stop を1回しか置けないモデルでは往復を1本で表せないため、
// **方向ごとに line を分け**、線形は同じポリラインの正順／逆順を使う。
// こうすると各方向で position_on_line が停車順に単調になり、在線計算がそのまま使える。
import fs from 'node:fs'
import path from 'node:path'
import { haversineMeters } from '@sendai/core'
import { resolveTime, type TimeCursor } from '../../src/services/timetableImport'
import {
  RAW_DIR, BUILD_DIR, KML_SOURCES, TIMETABLE_FILE, ROUTE_DEFS, STOP_CODES, STOP_ALIAS,
  MAX_SNAP_DIST_M, OPERATOR, SOURCE_ATTRIBUTION, REVISION_CODE, REVISION_NAME, REVISION_VALID_FROM,
} from './sources'

// -------------------------
// 入力の型（timetables.json）
// -------------------------

interface TtDirection {
  code: string
  name: string
  stops: string[]
  rows: (string | null)[][]
}
interface TtRoute {
  code: string
  name: string
  dayType: string
  extra?: boolean
  ridesLine?: string
  note?: string
  directions: TtDirection[]
}
interface TtFile { routes: TtRoute[] }

// -------------------------
// 出力の型
// -------------------------

interface BuiltLine {
  lineCode: string
  lineName: string
  lineColor: string
  operator: string
  coords: [number, number][]
}
interface BuiltStop {
  stopCode: string
  stopName: string
  lat: number
  lon: number
}
interface BuiltLineStop {
  lineCode: string
  stopCode: string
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
  tripType: string
  /**
   * 便の表示名。臨時便は本便の経路に相乗りするので line_name が本便のものになり、
   * そのままだと通常運行に見える。時刻表側の系統名＋方向名をここに持つ
   */
  serviceName: string
  /** 臨時増便か。運行期間が限られるので画面で区別する */
  isExtra: boolean
  originStopCode: string
  destinationStopCode: string
  stops: BuiltStopTime[]
}
interface Built {
  revision: { code: string; name: string; validFrom: string | null }
  lines: BuiltLine[]
  stops: BuiltStop[]
  lineStops: BuiltLineStop[]
  trips: BuiltTrip[]
}

// -------------------------
// KML 解析
// -------------------------

interface KmlFolder {
  name: string
  lines: { name: string; coords: [number, number][] }[]
  points: { name: string; lat: number; lon: number }[]
}

/** coordinates の "lon,lat[,alt] ..." を [lat, lon][] にする */
function parseCoords(raw: string): [number, number][] {
  return raw.trim().split(/\s+/).filter(Boolean).map((t) => {
    const [lon, lat] = t.split(',').map(Number)
    return [lat, lon] as [number, number]
  })
}

/** My Maps の KML を Folder 単位で読む。name は「和名\n英名」なので1行目を採る */
function parseKml(file: string): KmlFolder[] {
  const s = fs.readFileSync(path.join(RAW_DIR, file), 'utf-8')
  const out: KmlFolder[] = []
  for (const m of s.matchAll(/<Folder>([\s\S]*?)<\/Folder>/g)) {
    const body = m[1]
    const fname = /<name>([\s\S]*?)<\/name>/.exec(body)?.[1].trim().split('\n')[0] ?? ''
    const lines: KmlFolder['lines'] = []
    const points: KmlFolder['points'] = []
    for (const p of [...body.matchAll(/<Placemark>([\s\S]*?)<\/Placemark>/g)].map((x) => x[1])) {
      const nm = /<name>([\s\S]*?)<\/name>/.exec(p)?.[1].trim().split('\n')[0] ?? ''
      const cs = /<coordinates>([\s\S]*?)<\/coordinates>/.exec(p)?.[1]
      if (!cs) continue
      const pts = parseCoords(cs)
      if (/<LineString>/.test(p)) lines.push({ name: nm, coords: pts })
      else if (pts.length) points.push({ name: nm, lat: pts[0][0], lon: pts[0][1] })
    }
    out.push({ name: fname, lines, points })
  }
  return out
}

// -------------------------
// 線上位置の射影（カーソル付き）
// -------------------------

/** 線形の各頂点までの累積距離（m）と全長 */
function cumulative(coords: [number, number][]): { cum: number[]; total: number } {
  const cum = [0]
  let total = 0
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1])
    cum.push(total)
  }
  return { cum, total }
}

/** 候補どうしが別物とみなされる最小の弧長差。同じ通過を2つに割らないための間隔 */
const CANDIDATE_SEP_M = 200

/** 区間の想定速度がこれを超えたら転記ミスを疑う（km/h） */
const MAX_BUS_KMH = 70
/**
 * 同、下回ったら疑う（km/h）。徒歩並みの速さ。
 * 短い区間は停車時間が効くので下げてある（臨時便の 306m/5分＝3.7km/h は実在の値）。
 * 列が1行ずれた場合は 1km/h 未満になるのでこの値でも捕まる。
 */
const MIN_BUS_KMH = 3
/** 遅すぎ判定を掛ける最小の区間長（m）。これ未満は停車時間が支配するので見ない */
const SLOW_CHECK_MIN_M = 300

/**
 * (lat, lon) の射影候補を、経路上で**離れた極小点ごとに**列挙する。
 * 折返し・周回で同じ停留所の近くを2度通る経路では候補が複数出る。
 * 「最も近い1点」だけを見ると、片平便の青葉山駅のように
 * 終点の折返し地点（5m）が途中通過（50m）より近く、停車順が壊れる。
 */
function projectCandidates(
  coords: [number, number][],
  cum: number[],
  points: { lat: number; lon: number }[],
): { arc: number; dist: number }[] {
  const perSeg: { arc: number; dist: number }[] = []
  // 同じ停留所に複数のポール（方向別）がある。どれを使うかは決めず、全部を候補にして
  // 停車順に矛盾しない組み合わせを DP に選ばせる
  for (const { lat, lon } of points) {
    for (let i = 1; i < coords.length; i++) {
      const p = coords[i - 1], q = coords[i]
      const mx = 111320 * Math.cos((p[0] * Math.PI) / 180), my = 110540
      const bx = (q[1] - p[1]) * mx, by = (q[0] - p[0]) * my
      const px = (lon - p[1]) * mx, py = (lat - p[0]) * my
      const len2 = bx * bx + by * by || 1
      const t = Math.max(0, Math.min(1, (px * bx + py * by) / len2))
      perSeg.push({ arc: cum[i - 1] + t * Math.sqrt(len2), dist: Math.hypot(px - t * bx, py - t * by) })
    }
  }
  // 近い順に採り、既に採った候補から CANDIDATE_SEP_M 以内のものは同じ通過とみなして捨てる
  const sorted = [...perSeg].filter((s) => s.dist <= MAX_SNAP_DIST_M).sort((a, b) => a.dist - b.dist)
  const picked: { arc: number; dist: number }[] = []
  for (const s of sorted) {
    if (picked.some((p) => Math.abs(p.arc - s.arc) < CANDIDATE_SEP_M)) continue
    picked.push(s)
  }
  return picked.sort((a, b) => a.arc - b.arc)
}

interface WalkResult {
  ok: { name: string; pos: number; dist: number }[] | null
  /** 失敗したときの説明（どの停留所で詰まったか） */
  reason: string
}

/**
 * 停車順どおりに線形上の位置を割り当てる。
 * 各停留所の候補から「弧長が停車順に増える」組み合わせを選び、乖離の合計が最小のものを採る
 * （動的計画法）。貪欲に最寄りを採ると、折返し地点を先に掴んで後続が乗らなくなる。
 */
function walkStops(
  coords: [number, number][],
  order: { name: string; points: { lat: number; lon: number }[] }[],
): WalkResult {
  const { cum, total } = cumulative(coords)
  if (total <= 0) return { ok: null, reason: '線形の長さが0' }

  const cands = order.map((s) => projectCandidates(coords, cum, s.points))
  const empty = cands.findIndex((c) => c.length === 0)
  if (empty >= 0) {
    return { ok: null, reason: `${order[empty].name}: 経路から ${MAX_SNAP_DIST_M}m 以内に射影先なし` }
  }

  // best[i][j] = 停留所 i を候補 j に置いたときの、そこまでの乖離合計の最小
  const best: number[][] = cands.map((c) => c.map(() => Infinity))
  const from: number[][] = cands.map((c) => c.map(() => -1))
  cands[0].forEach((c, j) => { best[0][j] = c.dist })
  for (let i = 1; i < cands.length; i++) {
    for (let j = 0; j < cands[i].length; j++) {
      for (let k = 0; k < cands[i - 1].length; k++) {
        // 同じ停留所を続けて置かないよう、弧長は必ず増える向きだけを許す
        if (!(cands[i][j].arc > cands[i - 1][k].arc)) continue
        const v = best[i - 1][k] + cands[i][j].dist
        if (v < best[i][j]) { best[i][j] = v; from[i][j] = k }
      }
    }
    if (best[i].every((v) => v === Infinity)) {
      const prevArc = Math.min(...cands[i - 1].map((c) => c.arc)).toFixed(0)
      const arcs = cands[i].map((c) => `${c.arc.toFixed(0)}m/${c.dist.toFixed(0)}m`).join(', ')
      return {
        ok: null,
        reason: `${order[i].name}: 直前(${order[i - 1].name}, 最短 ${prevArc}m)より先に候補が無い（候補 ${arcs}）`,
      }
    }
  }

  const last = cands.length - 1
  let j = best[last].indexOf(Math.min(...best[last]))
  const chosen: { name: string; pos: number; dist: number }[] = []
  for (let i = last; i >= 0; i--) {
    chosen.unshift({ name: order[i].name, pos: cands[i][j].arc / total, dist: cands[i][j].dist })
    j = from[i][j]
  }
  return { ok: chosen, reason: '' }
}

// -------------------------
// ビルド本体
// -------------------------

function normalizeStopName(raw: string): string {
  const t = raw.trim()
  return STOP_ALIAS[t] ?? t
}

function main(): void {
  fs.mkdirSync(BUILD_DIR, { recursive: true })

  // ---- 1. KML から経路と停留所座標を読む ----
  const folders = KML_SOURCES.flatMap((s) => parseKml(s.file).map((f) => ({ ...f, file: s.file })))

  // 停留所の座標。**「バス停 Bus Stops」が実際のポール位置**で、
  // 「行き先 Destinations」は地図に置かれたラベル点で最大 88m ずれる（星陵キャンパス）。
  // 代表座標はバス停を優先し、行き先は射影の候補として後ろに添えるだけにする。
  const stopPoints = new Map<string, { lat: number; lon: number }[]>()
  for (const pass of ['バス停', '行き先']) {
    for (const f of folders) {
      if (!f.name.includes(pass)) continue
      for (const p of f.points) {
        if (!p.name) continue
        if (!stopPoints.has(p.name)) stopPoints.set(p.name, [])
        stopPoints.get(p.name)!.push({ lat: p.lat, lon: p.lon })
      }
    }
  }
  /** 地図に出す代表座標（バス停ポールの1つ目） */
  const stopPos = new Map(
    [...stopPoints].map(([name, pts]) => [name, pts[0]]),
  )

  const shapeOf = new Map<string, [number, number][]>()
  for (const def of ROUTE_DEFS) {
    const f = folders.find((x) => x.file === def.kmlFile && x.name.includes(def.folder))
    if (!f || f.lines.length === 0) throw new Error(`${def.name}: KML に経路の LineString がありません`)
    // Folder 内に LineString が複数あることは想定していない（現状は1本）
    shapeOf.set(def.code, f.lines[0].coords)
  }

  // ---- 2. 時刻表を読む ----
  const tt: TtFile = JSON.parse(fs.readFileSync(path.join(RAW_DIR, TIMETABLE_FILE), 'utf-8'))

  // ---- 3. 方向ごとに line を作り、停留所を線上へ射影する ----
  const lines: BuiltLine[] = []
  const lineStops: BuiltLineStop[] = []
  const usedStops = new Set<string>()
  /** timetables.json の route.code → その方向で使う line_code */
  const lineCodeOf = new Map<string, string>()

  for (const route of tt.routes) {
    // 臨時便は既存系統の経路に相乗りする（自前の線形を持たない）
    const shapeRouteCode = route.ridesLine ?? route.code
    const def = ROUTE_DEFS.find((d) => d.code === shapeRouteCode)
    if (!def) throw new Error(`${route.code}: 経路の定義（ROUTE_DEFS）がありません`)
    const base = shapeOf.get(shapeRouteCode)
    if (!base) throw new Error(`${route.code}: 線形がありません`)

    for (const dir of route.directions) {
      const lineCode = `CB-${shapeRouteCode}-${dir.code}`
      lineCodeOf.set(`${route.code}:${dir.code}`, lineCode)

      const order = dir.stops.map((raw) => {
        const name = normalizeStopName(raw)
        const points = stopPoints.get(name)
        if (!points?.length) throw new Error(`${route.name} ${dir.name}: 停留所 "${name}" の座標が KML にありません`)
        return { name, points }
      })

      // 既に同じ line を作ってあるなら（臨時便が本便に相乗り）検証だけして飛ばす
      const existing = lines.find((l) => l.lineCode === lineCode)
      if (existing) {
        const check = walkStops(existing.coords, order)
        if (!check.ok) {
          throw new Error(`${route.name} ${dir.name}: 相乗り先 ${lineCode} の線形に停車順どおり乗りません — ${check.reason}`)
        }
        continue
      }

      // 正順と逆順を試し、停車順どおりに単調に乗るほうを採る
      const forward = walkStops(base, order)
      const reversed = walkStops([...base].reverse(), order)
      const walked = forward.ok ?? reversed.ok
      if (!walked) {
        throw new Error(
          `${route.name} ${dir.name}: 経路の線形に停車順どおり乗りません\n` +
          `    正順: ${forward.reason}\n    逆順: ${reversed.reason}`,
        )
      }
      const coords = forward.ok ? base : [...base].reverse()

      lines.push({
        lineCode,
        lineName: `${def.name}（${dir.name}）`,
        lineColor: def.color,
        operator: OPERATOR,
        coords,
      })
      walked.forEach((w, i) => {
        const code = STOP_CODES[w.name]
        if (!code) throw new Error(`停留所 "${w.name}" の stop_code が未定義です（sources.ts）`)
        usedStops.add(w.name)
        lineStops.push({
          lineCode,
          stopCode: code,
          stopOrder: i + 1,
          positionOnLine: w.pos,
          distanceToLineM: w.dist,
        })
      })
    }
  }

  const stops: BuiltStop[] = [...usedStops].map((name) => {
    const p = stopPos.get(name)
    const code = STOP_CODES[name]
    if (!p || !code) throw new Error(`停留所 "${name}" の座標または stop_code がありません`)
    return { stopCode: code, stopName: name, lat: p.lat, lon: p.lon }
  }).sort((a, b) => a.stopCode.localeCompare(b.stopCode))

  // ---- 4. 便を作る ----
  const trips: BuiltTrip[] = []
  /** 転記ミスが疑われる行。ビルドは通すが最後にまとめて出す */
  const suspects: string[] = []
  for (const route of tt.routes) {
    const shapeRouteCode = route.ridesLine ?? route.code
    const def = ROUTE_DEFS.find((d) => d.code === shapeRouteCode)
    if (!def) throw new Error(`${route.code}: 経路の定義がありません`)
    for (const dir of route.directions) {
      const lineCode = lineCodeOf.get(`${route.code}:${dir.code}`)
      if (!lineCode) throw new Error(`${route.code}:${dir.code}: line が作られていません`)
      dir.rows.forEach((row, n) => {
        let cursor: TimeCursor | null = null
        const stopTimes: BuiltStopTime[] = []
        dir.stops.forEach((rawName, i) => {
          const raw = row[i]
          if (raw == null || String(raw).trim() === '' || String(raw).trim() === '—') return
          const name = normalizeStopName(rawName)
          const code = STOP_CODES[name]
          if (!code) throw new Error(`停留所 "${name}" の stop_code が未定義です`)
          const t = resolveTime(raw, null, cursor, `${route.name} ${dir.name} ${n + 1}本目 ${name}`)
          if (t.time == null || t.abs == null) return
          // キャンパスバスは日を跨がない（最終でも 23:36）。day が立つのは時刻が前の停留所より
          // 戻っているということで、転記ミスの疑いが濃い。resolveTime は黙って翌日に繰り上げるので、
          // ここで捨てて記録する（誤った時刻を DB に入れて嘘の在線位置を出さない）
          if (t.day > 0) {
            suspects.push(
              `${route.name} ${dir.name} ${n + 1}本目 ${name}: "${raw}" が直前より前の時刻。` +
              `この停車を落とした（原本PDFで要確認）`,
            )
            return
          }
          cursor = { abs: t.abs, day: t.day }
          stopTimes.push({ stopCode: code, stopSequence: stopTimes.length + 1, time: t.time, day: t.day, stopType: 'stop' })
        })
        if (stopTimes.length < 2) {
          throw new Error(`${route.name} ${dir.name}: ${n + 1}本目の停車が足りません`)
        }
        stopTimes[0].stopType = 'origin'
        stopTimes[stopTimes.length - 1].stopType = 'terminal'
        trips.push({
          tripNo: `${route.code}-${dir.code}${String(n + 1).padStart(2, '0')}`,
          lineCode,
          dayType: route.dayType,
          tripType: def.tripType,
          serviceName: `${route.name}（${dir.name}）`,
          isExtra: route.extra === true,
          originStopCode: stopTimes[0].stopCode,
          destinationStopCode: stopTimes[stopTimes.length - 1].stopCode,
          stops: stopTimes,
        })
      })
    }
  }

  // ---- 4b. 区間の想定速度が物理的にありえない便を探す ----
  //
  // 手起こしなので、列がずれて印刷された表を読み違える事故が起きる。
  // 時刻が「戻る」ずれは day>0 で捕まるが、前に進んだままずれる場合は捕まらない。
  //
  // 「他の便の所要時間と比べる」方式は使わない。臨時便（直行なので速い）や
  // 夕方の渋滞（星陵行きは 12分→17分になる）を誤って弾いてしまうため。
  // 代わりに**経路上の距離と所要時間から速度を出し、バスとしてありえない値だけ**を疑う。
  // 列が1行ずれると数百mを数十分かけることになるので、遅すぎる側で確実に引っかかる。
  const minutesOf = (s: BuiltStopTime) => Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3, 5)) + s.day * 1440
  const lineLenM = new Map(lines.map((l) => [l.lineCode, cumulative(l.coords).total]))
  const posOf = new Map(lineStops.map((ls) => [`${ls.lineCode}|${ls.stopCode}`, ls.positionOnLine]))
  for (const t of trips) {
    const total = lineLenM.get(t.lineCode) ?? 0
    for (let i = 0; i < t.stops.length - 1; i++) {
      const a = posOf.get(`${t.lineCode}|${t.stops[i].stopCode}`)
      const b = posOf.get(`${t.lineCode}|${t.stops[i + 1].stopCode}`)
      if (a == null || b == null || total <= 0) continue
      const meters = Math.abs(b - a) * total
      const min = minutesOf(t.stops[i + 1]) - minutesOf(t.stops[i])
      if (min <= 0) continue // 時刻が進んでいない区間は day 側の検査で捕まる
      const kmh = (meters / 1000) / (min / 60)
      // 停車時間が支配する短い区間は遅い側を見ない（数十mを1分でも 3km/h 未満になる）
      const tooSlow = meters >= SLOW_CHECK_MIN_M && kmh < MIN_BUS_KMH
      if (kmh > MAX_BUS_KMH || tooSlow) {
        suspects.push(
          `${t.tripNo} ${t.stops[i].stopCode}→${t.stops[i + 1].stopCode}: ` +
          `${meters.toFixed(0)}m を ${min}分（${kmh.toFixed(1)}km/h）  ← バスの速度としてありえない`,
        )
      }
    }
  }

  // ---- 5. 出力 ----
  const built: Built = {
    revision: { code: REVISION_CODE, name: REVISION_NAME, validFrom: REVISION_VALID_FROM },
    lines, stops, lineStops, trips,
  }
  fs.writeFileSync(path.join(BUILD_DIR, 'campusbus.json'), JSON.stringify(built, null, 1))
  fs.writeFileSync(path.join(BUILD_DIR, 'seed.sql'), buildSql(built))

  const stopTimeCount = trips.reduce((a, t) => a + t.stops.length, 0)
  const worst = Math.max(...lineStops.map((s) => s.distanceToLineM))
  console.log(`路線     ${lines.length}（方向ごとに1本）`)
  for (const l of lines) console.log(`           ${l.lineCode.padEnd(9)} ${l.lineName.padEnd(24)} ${String(l.coords.length).padStart(4)}点`)
  console.log(`停留所   ${stops.length}  最大乖離 ${worst.toFixed(0)}m`)
  console.log(`便       ${trips.length}`)
  console.log(`停車     ${stopTimeCount}`)
  console.log(`出力     ${BUILD_DIR}`)
  if (suspects.length) {
    console.log()
    console.log(`⚠ 転記の要確認 ${suspects.length}件（原本PDFと突き合わせること）`)
    for (const s of suspects) console.log(`   ${s}`)
  }
}

// -------------------------
// SQL の生成
// -------------------------

function q(v: string | null): string {
  if (v == null) return 'NULL'
  return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
}

/** 冪等な投入 SQL。自然キー（line_code / stop_code / trip_no）で upsert する */
function buildSql(b: Built): string {
  const out: string[] = []
  out.push('-- data/campusbus/build/seed.sql — 自動生成。手で編集しないこと')
  out.push('-- 生成元: apps/api/scripts/campusbus/build.ts')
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
    const geo = JSON.stringify({ type: 'LineString', coordinates: l.coords.map(([lat, lon]) => [lon, lat]) })
    out.push(`INSERT INTO line_shapes (line_id, geometry_json, geometry_type, coordinates_count, source_url, source_type, is_active)
SELECT line_id, ${q(geo)}, 'LineString', ${l.coords.length}, 'https://sites.google.com/tohoku.ac.jp/asset-campusbus/japanese/service-route', 'mymaps', 1
FROM \`lines\` WHERE line_code=${q(l.lineCode)}
ON DUPLICATE KEY UPDATE geometry_json=VALUES(geometry_json), coordinates_count=VALUES(coordinates_count),
  geometry_type=VALUES(geometry_type), source_url=VALUES(source_url), source_type=VALUES(source_type);`)
  }

  for (const s of b.stops) {
    out.push(`INSERT INTO stops (stop_code, stop_name, stop_lat, stop_lon, is_active)
VALUES (${q(s.stopCode)}, ${q(s.stopName)}, ${s.lat}, ${s.lon}, 1)
ON DUPLICATE KEY UPDATE stop_name=VALUES(stop_name), stop_lat=VALUES(stop_lat), stop_lon=VALUES(stop_lon);`)
  }

  // line_stops に一意キーが無いため、路線ごとに消して入れ直す
  for (const l of b.lines) {
    out.push(`DELETE ls FROM line_stops ls JOIN \`lines\` l ON l.line_id=ls.line_id WHERE l.line_code=${q(l.lineCode)};`)
  }
  for (const s of b.lineStops) {
    out.push(`INSERT INTO line_stops (line_id, stop_id, stop_order, position_on_line, distance_to_line_m)
SELECT l.line_id, st.stop_id, ${s.stopOrder}, ${s.positionOnLine.toFixed(9)}, ${s.distanceToLineM.toFixed(2)}
FROM \`lines\` l JOIN stops st ON st.stop_code=${q(s.stopCode)} WHERE l.line_code=${q(s.lineCode)};`)
  }

  for (const t of b.trips) {
    out.push(`INSERT INTO trips (revision_id, line_id, trip_no, trip_type, day_type, origin_stop_id, destination_stop_id, is_active)
SELECT r.revision_id, l.line_id, ${q(t.tripNo)}, ${q(t.tripType)}, ${q(t.dayType)}, o.stop_id, d.stop_id, 1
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

main()
