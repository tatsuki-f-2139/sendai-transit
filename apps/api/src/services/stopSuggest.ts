// apps/api/src/services/stopSuggest.ts — 欠落駅の検出（入力枠を出すための駅の同定）
//
// **時刻・day・種別の推定値は返さない。** 在線描画には coordsForSegment のフォールバックが
// あり、中間駅が無くても破綻しないため、システムが値を埋める必要はない。
// この service の役割は「欠落していると算出できる駅を列挙すること」だけで、
// 値はユーザーが入力枠に任意で入力する。
//
// 仕様: commit/20260715_timetable_add_tool/PLAN.md §5 / API.md §3
import { eq, inArray } from 'drizzle-orm'
import type { DB } from '../db/index'
import { tripTimetable, lineStops, lineConnections, lines, stops } from '../db/schema'
import { toAbs, buildConnSet, isSwitchable } from './timetableImport'
import type { StopGap, GapSlot, GapRoute } from '@sendai/types'

type Tx = Parameters<Parameters<DB['transaction']>[0]>[0]
type DbLike = DB | Tx

/** 経路候補の上限。超えたら乗換回数昇順で切り truncated を立てる（PLAN.md §5.2.1） */
const MAX_ROUTES = 8
/** 返す経路の乗換回数の幅。最小のみだと実際の経由が1回多い迂回のときに取りこぼす */
const EXTRA_TRANSFERS = 1
/** 1つの線区列から展開する接続駅の組合せの上限（線区ペアの接続駅は実測で最大3） */
const MAX_CONN_COMBOS = 32

interface StopRow {
  id: number
  stopId: number | null
  stopName: string | null
  lineStopId: number | null
  lineId: number | null
  stopOrder: number | null
  abs: number | null
}

interface LineStopRow {
  lineStopId: number
  lineId: number
  stopId: number
  stopName: string | null
  stopOrder: number
}

/** 線区グラフ: lineId → (相手 lineId → 乗換駅の集合) */
type LineGraph = Map<number, Map<number, number[]>>

interface GapContext {
  stops: StopRow[]
  /** lineId → その線区の駅（stopOrder 昇順） */
  byLine: Map<number, LineStopRow[]>
  /** stopId → その駅が属する線区（equivLines 用） */
  linesOf: Map<number, number[]>
  lineNames: Map<number, string>
  graph: LineGraph
  /** 線区切替が許可される駅の集合。timetableImport と同じ表現を使う */
  connSet: Set<string>
  stopNames: Map<number, string>
}

/**
 * 駅 S に停車が線区 L として登録されているとき、L と**等価に読める**線区を返す。
 *
 * 停車行が持つ線区は「駅の同一性」ではない。追分は室蘭線と石勝線の両方の駅であり、
 * `line_connections` に (室蘭線, 石勝線) @ 追分 がある＝その駅で線区を切り替えられる。
 * よって「室蘭線の追分」と「石勝線の追分」は同じ物理的停車の別の書き方でしかなく、
 * どちらで登録されているかで検出結果が変わってはいけない。
 *
 * 推移的に閉じる（L↔M と M↔N がその駅で繋がるなら L と N も等価）。
 * 閉じておくことで「その駅自身で乗り換えるだけの冗長な経路」を捨てても取りこぼさない。
 */
function equivLines(ctx: GapContext, stopId: number, lineId: number): number[] {
  const all = ctx.linesOf.get(stopId) ?? []
  const out = [lineId]
  for (let i = 0; i < out.length; i++) {
    for (const m of all) {
      if (!out.includes(m) && isSwitchable(ctx.connSet, out[i], m, stopId)) out.push(m)
    }
  }
  return out
}

/** 便の停車列を、線区・停留所順・絶対秒つきで読む */
async function loadStops(tx: DbLike, tripId: number): Promise<StopRow[]> {
  const rows = await tx
    .select({
      id: tripTimetable.id,
      stopId: tripTimetable.stopId,
      stopName: stops.stopName,
      lineStopId: tripTimetable.lineStopId,
      lineId: lineStops.lineId,
      stopOrder: lineStops.stopOrder,
      arrivalTime: tripTimetable.arrivalTime,
      arrivalDay: tripTimetable.arrivalDay,
      departureTime: tripTimetable.departureTime,
      departureDay: tripTimetable.departureDay,
    })
    .from(tripTimetable)
    .leftJoin(stops, eq(stops.stopId, tripTimetable.stopId))
    .leftJoin(lineStops, eq(lineStops.lineStopId, tripTimetable.lineStopId))
    .where(eq(tripTimetable.tripId, tripId))
    .orderBy(tripTimetable.stopSequence)

  return rows.map((r) => ({
    id: r.id,
    stopId: r.stopId,
    stopName: r.stopName,
    lineStopId: r.lineStopId,
    lineId: r.lineId,
    stopOrder: r.stopOrder,
    abs: toAbs(r.arrivalTime, r.arrivalDay) ?? toAbs(r.departureTime, r.departureDay),
  }))
}

/** 線区グラフと停留所順テーブルを読む */
async function loadContext(tx: DbLike, tripStops: StopRow[]): Promise<GapContext> {
  const lsRows = await tx
    .select({
      lineStopId: lineStops.lineStopId,
      lineId: lineStops.lineId,
      stopId: lineStops.stopId,
      stopName: stops.stopName,
      stopOrder: lineStops.stopOrder,
    })
    .from(lineStops)
    .leftJoin(stops, eq(stops.stopId, lineStops.stopId))

  const byLine = new Map<number, LineStopRow[]>()
  const linesOf = new Map<number, number[]>()
  const stopNames = new Map<number, string>()
  for (const r of lsRows) {
    if (r.stopId == null) continue
    if (!byLine.has(r.lineId)) byLine.set(r.lineId, [])
    byLine.get(r.lineId)!.push({
      lineStopId: r.lineStopId, lineId: r.lineId, stopId: r.stopId,
      stopName: r.stopName, stopOrder: r.stopOrder,
    })
    if (!linesOf.has(r.stopId)) linesOf.set(r.stopId, [])
    if (!linesOf.get(r.stopId)!.includes(r.lineId)) linesOf.get(r.stopId)!.push(r.lineId)
    if (r.stopName) stopNames.set(r.stopId, r.stopName)
  }
  for (const arr of byLine.values()) arr.sort((a, b) => a.stopOrder - b.stopOrder)

  const lineRows = await tx.select({ lineId: lines.lineId, lineName: lines.lineName }).from(lines)
  const connRows = await tx
    .select({ lineIdA: lineConnections.lineIdA, lineIdB: lineConnections.lineIdB, stopId: lineConnections.stopId })
    .from(lineConnections)

  // 無向グラフ（ノード = 線区、エッジ = 接続駅）
  const graph: LineGraph = new Map()
  const addEdge = (a: number, b: number, sid: number) => {
    if (!graph.has(a)) graph.set(a, new Map())
    const m = graph.get(a)!
    if (!m.has(b)) m.set(b, [])
    if (!m.get(b)!.includes(sid)) m.get(b)!.push(sid)
  }
  for (const r of connRows) {
    addEdge(r.lineIdA, r.lineIdB, r.stopId)
    addEdge(r.lineIdB, r.lineIdA, r.stopId)
  }

  const names = new Map(lineRows.map((r) => [r.lineId, r.lineName]))
  for (const s of tripStops) if (s.stopId != null && s.stopName) stopNames.set(s.stopId, s.stopName)
  return { stops: tripStops, byLine, linesOf, lineNames: names, graph, connSet: buildConnSet(connRows), stopNames }
}

/**
 * 線区 L 上で、駅 a と 駅 b の間にある駅を進行方向順に返す（両端は含まない）。
 *
 * 枠に出すのは「この2駅の間にある駅」であって、便の他の場所に同じ駅があっても外さない。
 * 便は同じ駅を2回通ることがあるため（例: 2070〜3099〜99 は 奥羽線 → 青森信号場 → 東青森 →
 * **青森信号場** → 函館方面 と青森信号場を2回通り、系統表には2回目しか書かれていない）。
 * 除外すると、その1回目を入力する枠が出せない。
 */
function stopsBetween(ctx: GapContext, lineId: number, fromStopId: number, toStopId: number): LineStopRow[] {
  const list = ctx.byLine.get(lineId)
  if (!list) return []
  const fromIdx = list.findIndex((r) => r.stopId === fromStopId)
  const toIdx = list.findIndex((r) => r.stopId === toStopId)
  if (fromIdx < 0 || toIdx < 0) return []
  if (fromIdx === toIdx) return []
  // 下り(order 増)・上り(order 減)の両対応
  const slice = fromIdx < toIdx ? list.slice(fromIdx + 1, toIdx) : list.slice(toIdx + 1, fromIdx).reverse()
  return slice
}

function toSlot(r: LineStopRow): GapSlot {
  return {
    stopId: r.stopId,
    stopName: r.stopName,
    lineStopId: r.lineStopId,
    lineId: r.lineId,
    stopOrder: r.stopOrder,
  }
}

/**
 * 線区グラフを BFS し、from線区 → to線区 の経路を候補として列挙する。
 * 1本に絞らない（PLAN.md §5.2.1）。乗換回数 最小〜最小+1 を返し、上限 MAX_ROUTES で切る。
 */
function findRoutes(ctx: GapContext, fromLine: number, toLine: number): { routes: number[][]; truncated: boolean } {
  if (fromLine === toLine) return { routes: [[fromLine]], truncated: false }
  const found: number[][] = []
  let minLen: number | null = null
  // パスを保持しながら BFS（同一線区の再訪はパス内で禁止）
  const queue: number[][] = [[fromLine]]
  while (queue.length > 0) {
    const path = queue.shift()!
    const last = path[path.length - 1]
    if (minLen != null && path.length > minLen + EXTRA_TRANSFERS) continue
    if (last === toLine) {
      if (minLen == null) minLen = path.length
      found.push(path)
      continue
    }
    for (const next of ctx.graph.get(last)?.keys() ?? []) {
      if (path.includes(next)) continue
      queue.push([...path, next])
    }
  }
  // 乗換回数昇順 → 経由停留所数昇順
  found.sort((a, b) => a.length - b.length)
  return { routes: found.slice(0, MAX_ROUTES), truncated: found.length > MAX_ROUTES }
}

/**
 * 経路候補。`verified` は「この経路の全区間を停留所順表の上で追い切れた」ことを表す。
 * 追い切れていない経路の `slots` が空でも「間に駅が無い」証明にはならない
 * （接続駅が相手線区の停留所順表に無い組が実在する: しなの鉄道線↔えちごトキめき鉄道線 @ 妙高高原）。
 */
interface RouteCandidate extends GapRoute {
  verified: boolean
}

/** 経路（線区列 + 各乗換点で使う接続駅）から、経由駅と補完される駅列を組み立てる */
function assembleRoute(
  ctx: GapContext, path: number[], connStopIds: number[], fromStopId: number, toStopId: number,
): RouteCandidate {
  const via: GapRoute['via'] = []
  const slots: GapSlot[] = []
  let cursor = fromStopId
  // 両端の駅が起点・終点の線区の停留所順表に載っていなければ、この経路は追い切れていない
  let verified =
    (ctx.byLine.get(path[0])?.some((r) => r.stopId === fromStopId) ?? false) &&
    (ctx.byLine.get(path[path.length - 1])?.some((r) => r.stopId === toStopId) ?? false)

  for (let i = 0; i < path.length - 1; i++) {
    const lineA = path[i]
    const lineB = path[i + 1]
    const connStopId = connStopIds[i]
    slots.push(...stopsBetween(ctx, lineA, cursor, connStopId).map(toSlot))
    // 共有駅（線区の切替点）は在線描画のアンカーになるので、枠で最重要として区別できるよう印を付ける
    const connRow = ctx.byLine.get(lineA)?.find((r) => r.stopId === connStopId)
    if (!connRow) verified = false
    if (connRow && connStopId !== cursor && connStopId !== toStopId) {
      slots.push({ ...toSlot(connRow), isConnection: true, betweenLines: [lineA, lineB] })
    }
    via.push({
      stopId: connStopId,
      stopName: ctx.stopNames.get(connStopId) ?? null,
      betweenLines: [lineA, lineB],
    })
    cursor = connStopId
  }
  const lastLine = path[path.length - 1]
  slots.push(...stopsBetween(ctx, lastLine, cursor, toStopId).map(toSlot))

  const label = path
    .map((l, i) => (i === 0 ? ctx.lineNames.get(l) ?? `線区${l}` : `〈${via[i - 1]?.stopName ?? '?'}〉→ ${ctx.lineNames.get(l) ?? `線区${l}`}`))
    .join(' → ')
  return {
    routeId: path.join('-') + ':' + via.map((v) => v.stopId).join('-'),
    lines: path,
    via,
    transfers: path.length - 1,
    label,
    slots,
    verified,
  }
}

/**
 * 線区列から経路候補を展開する。
 * 線区ペアをつなぐ接続駅は1つとは限らない（東北線↔常磐線 = 田端信号場/岩沼、
 * 東海道山陽線↔鹿児島線 = 北九州タ/福岡タ）ので、**選び方すべて**を候補にする。
 */
function buildRoutes(
  ctx: GapContext, path: number[], fromStopId: number, toStopId: number,
): RouteCandidate[] {
  const choices: number[][] = []
  for (let i = 0; i < path.length - 1; i++) {
    const conn = ctx.graph.get(path[i])?.get(path[i + 1]) ?? []
    if (conn.length === 0) return []
    choices.push(conn)
  }
  const out: RouteCandidate[] = []
  const walk = (hop: number, chosen: number[]): void => {
    if (out.length >= MAX_CONN_COMBOS) return
    if (hop === choices.length) {
      out.push(assembleRoute(ctx, path, chosen, fromStopId, toStopId))
      return
    }
    for (const sid of choices[hop]) walk(hop + 1, [...chosen, sid])
  }
  walk(0, [])
  return out
}

/** 起点線区・終点線区の組から、経路候補を重複なく集める */
function collectRoutes(
  ctx: GapContext, fromLines: number[], toLines: number[], fromStopId: number, toStopId: number,
): { routes: RouteCandidate[]; truncated: boolean } {
  const byId = new Map<string, RouteCandidate>()
  let truncated = false
  for (const fl of fromLines) {
    for (const tl of toLines) {
      const found = findRoutes(ctx, fl, tl)
      truncated ||= found.truncated
      for (const p of found.routes) {
        for (const r of buildRoutes(ctx, p, fromStopId, toStopId)) {
          if (!byId.has(r.routeId)) byId.set(r.routeId, r)
        }
      }
    }
  }
  // 乗換回数昇順 → 補完停留所数昇順（正しい経路ほど上位に残す）
  const routes = [...byId.values()].sort((a, b) => a.transfers - b.transfers || a.slots.length - b.slots.length)
  return { routes, truncated }
}

/**
 * 便の停車列から、入力されているべきなのに欠落している駅を検出する。
 * 返すのは駅の同定情報のみ（時刻・day・種別の推定はしない）。
 */
export async function detectGaps(tx: DbLike, tripId: number): Promise<StopGap[]> {
  const stops = await loadStops(tx, tripId)
  if (stops.length < 2) return []
  const ctx = await loadContext(tx, stops)
  const gaps: StopGap[] = []

  for (let i = 0; i < stops.length; i++) {
    const a = stops[i]
    // 線区未割当の駅は前後の連続性を検証できない（警告のみ・補完駅列は出さない）
    if (a.lineStopId == null || a.lineId == null) {
      gaps.push({
        type: 'unassigned',
        afterStopId: null, beforeStopId: null, atStopId: a.id,
        fromName: a.stopName, toName: null,
        message: `${a.stopName ?? '?'} が線区未割当のため、前後の連続性を検証できません`,
        slots: [],
      })
      continue
    }
    const b = stops[i + 1]
    if (!b || b.lineStopId == null || b.lineId == null || a.stopId == null || b.stopId == null) continue

    const bounds = { afterAbs: a.abs, beforeAbs: b.abs }

    if (a.lineId === b.lineId) {
      // 同一線区: stop_order の間にある駅のうち、この便に無いもの
      const slots = stopsBetween(ctx, a.lineId, a.stopId, b.stopId).map(toSlot)
      if (slots.length === 0) continue
      const lineName = ctx.lineNames.get(a.lineId) ?? `線区${a.lineId}`
      gaps.push({
        type: 'intermediate',
        afterStopId: a.id, beforeStopId: b.id,
        fromName: a.stopName, toName: b.stopName,
        lineId: a.lineId, lineName,
        message: `${lineName} ${a.stopName ?? '?'}〜${b.stopName ?? '?'} の間に ${slots.length} 駅が未入力です`,
        slots, bounds,
      })
      continue
    }

    // 線区が変わる。
    // 「間に駅が1つも無い経路が成立するなら欠落は無い＝gap ではない」で判定する。
    // 直接の共有駅での乗り継ぎ（追分で室蘭線→石勝線）も、間に線区を挟んで両端が接続駅である場合
    // （新得〈根室線→石勝線〉→ 追分〈石勝線→室蘭線〉）も、この一般形で拾える。
    //
    // 「乗り継ぎ駅が正しければ gap ではない」としてはいけない。乗り継ぎが正当かと、
    // 停留所が欠けていないかは別の問い。乗り継ぎ自体は正当でも、
    // 切替後の路線に途中停留所が欠けていることがある。
    //
    // 判定には**保存ラベルのみ**を使い、等価ラベル（equivLines）まで緩めない。
    // 緩めると、線区によって隣接だったり間に駅があったりする組で本物の欠落を握り潰すため
    // （北九州タ↔福岡タ = 東海道山陽線では隣接・鹿児島線では間に3駅）。
    const stored = collectRoutes(ctx, [a.lineId], [b.lineId], a.stopId, b.stopId)
    if (stored.routes.some((r) => r.verified && r.slots.length === 0)) continue

    // 候補の列挙は等価ラベルまで広げる。追分が室蘭線として登録されていても、
    // 石勝線から出発する経路を候補に出さなければ正解に辿り着けない。
    const { routes: all, truncated: pathsTruncated } = collectRoutes(
      ctx,
      equivLines(ctx, a.stopId, a.lineId),
      equivLines(ctx, b.stopId, b.lineId),
      a.stopId, b.stopId,
    )
    // 補完駅0件の経路は入力枠を1つも生まないので選択肢にしない。
    // 両端の駅そのもので乗り換えるだけの経路も、その線区を起点/終点に取った経路と同じものが
    // 必ず列挙されている（equivLines が推移的に閉じているため）ので、乗換回数だけ多い重複を捨てる
    const usable = all.filter((r) =>
      r.slots.length > 0 &&
      r.via[0]?.stopId !== a.stopId &&
      r.via[r.via.length - 1]?.stopId !== b.stopId)
    const routes: GapRoute[] = usable.slice(0, MAX_ROUTES).map(({ verified: _v, ...r }) => r)
    const truncated = pathsTruncated || usable.length > MAX_ROUTES
    const fromLineName = ctx.lineNames.get(a.lineId) ?? `線区${a.lineId}`
    const toLineName = ctx.lineNames.get(b.lineId) ?? `線区${b.lineId}`
    gaps.push({
      type: 'line_break',
      afterStopId: a.id, beforeStopId: b.id,
      fromName: a.stopName, toName: b.stopName,
      fromLineId: a.lineId, toLineId: b.lineId,
      message: routes.length > 0
        ? `${fromLineName} → ${toLineName} の乗り継ぎ駅が未登録です（経路候補 ${routes.length} 件）`
        : `${fromLineName} → ${toLineName} をつなぐ経路が line_connections にありません（接続駅の登録が必要です）`,
      slots: [],
      routes,
      truncated,
      unreachable: all.length === 0,
      bounds,
    })
  }
  return gaps
}
