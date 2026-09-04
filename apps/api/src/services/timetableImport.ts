// apps/api/src/services/timetableImport.ts — 時刻表投入の共通ロジック
//
// day 規則・停留所名の名寄せ・線区割当・stop_sequence 再採番の唯一の実装。
// API（/import/plan, /import/apply, /stops/bulk）と CLI（scripts/timetable/*.mjs）が
// ここを共用する。規則を二重に持たないこと。
//
// 仕様: commit/20260715_timetable_add_tool/PLAN.md §3.2（day）／§3.4（再採番）
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { DB } from '../db/index'

/** db.transaction のコールバック引数（トランザクション実行子）の型。mergeTrips と同じ扱い */
type Tx = Parameters<Parameters<DB['transaction']>[0]>[0]
/** db 本体でもトランザクション内でも呼べる、という意味の型 */
type DbLike = DB | Tx
import { trips, tripTimetable, timetableRevisions, stops, lineStops, lineConnections } from '../db/schema'
import {
  TIMETABLE_DOC_FORMAT, IMPORT_MODES, STOP_TYPES,
  type TimetableDocument, type TimetableDocTrip, type TimetableDocStop,
  type ImportPlan, type ImportTripPlan, type ImportCandidate, type ImportResolution,
  type ImportApplyResult, type ResolvedTimeRow, type ImportMode,
} from '@sendai/types'

/** 投入時の検証エラー。routes 側で 400 と error.name にマップする */
export class TimetableError extends Error {
  constructor(name: string, message: string, readonly details?: unknown) {
    super(message)
    this.name = name
  }
}

// -------------------------
// 時刻と day（PLAN.md §3.2）
// -------------------------

/** day の上限。表記ミス・自動繰上げの暴走を止めるためのガード */
export const DAY_MAX = 14
/** 時刻表記の時(H)の上限。24時超え表記は 47 まで受理し、48 以上は表記ミスとみなす */
const HOUR_MAX = 47
const SEC_PER_DAY = 86400

/** "HH:MM:SS" → 秒。day は含めない */
export function parseTimeToSeconds(time: string): number {
  const [h, m, s] = time.split(':').map(Number)
  return h * 3600 + m * 60 + s
}

/**
 * 時刻表記を検証し、"HH:MM:SS" と 24時超え表記による繰上げ日数に分解する。
 * "通過" / null / 空文字 は時刻なし（null）。
 * @throws TimetableError('ValidationError') 書式不正・48時以上
 */
export function normTime(raw: unknown): { time: string; carryDay: number } | null {
  if (raw == null) return null
  const t = String(raw).trim()
  if (t === '' || t === '通過') return null
  const m = t.match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/)
  if (!m) {
    throw new TimetableError('ValidationError', `時刻の書式が不正です: "${t}"（H:MM / H:MM:SS / 通過）`)
  }
  const h = Number(m[1])
  if (h > HOUR_MAX) {
    throw new TimetableError('ValidationError', `時刻の時が不正です: "${t}"（0〜${HOUR_MAX} 時。48 時以上は表記ミス）`)
  }
  const carryDay = Math.floor(h / 24)
  const hh = String(h % 24).padStart(2, '0')
  return { time: `${hh}:${m[2]}:${m[3] ?? '00'}`, carryDay }
}

/** day を "当日 / 翌 / 翌々 / +N日" で表示する */
export function dayLabel(day: number): string {
  if (day === 0) return '当日'
  if (day === 1) return '翌'
  if (day === 2) return '翌々'
  return `+${day}日`
}

/** 絶対秒。day を跨いだ時刻の比較・整列はすべてこの値で行う */
export function toAbs(time: string | null | undefined, day: number | null | undefined): number | null {
  if (time == null) return null
  return parseTimeToSeconds(time) + (day ?? 0) * SEC_PER_DAY
}

export interface ResolvedTime {
  time: string | null
  day: number
  abs: number | null
}

/** 直前に確定した時刻。自動繰上げの基準になる */
export interface TimeCursor {
  abs: number
  day: number
}

/**
 * 1つの時刻を確定する（PLAN.md §3.2 の処理順 1〜6）。
 * - 明示 day あり: day = 明示 + 24時超えの繰上げ。自動繰上げはしない
 * - 明示 day なし: day = 直前の day + 繰上げ。直前の abs より小さければ +1 日して再評価
 * - +1 日でも解消しないときは TimeOrderError（2日以上の飛びは自動推定しない）
 *
 * @param label エラーメッセージに出す位置（停留所名など）
 */
export function resolveTime(
  raw: unknown,
  explicitDay: number | null | undefined,
  prev: TimeCursor | null,
  label = '',
): ResolvedTime {
  const n = normTime(raw)
  if (!n) return { time: null, day: 0, abs: null }

  // 24時超え表記(carryDay>0)は「始発日からの絶対表記」。"26:11" は常に 翌 02:11 であって、
  // 前の駅の day に足すものではない（足すと 塩尻 24:07(翌) の次の 甲府 26:11 が翌々になる）。
  // 明示 day がある場合のみ、その day を基準に加算する（"25:10" + arrDay:1 → 翌々 01:10）。
  const base = explicitDay ?? (n.carryDay > 0 ? 0 : prev?.day ?? 0)
  let day = base + n.carryDay
  let abs = parseTimeToSeconds(n.time) + day * SEC_PER_DAY

  // 自動繰上げは明示 day が無いときだけ。1回だけ +1 する
  if (explicitDay == null && prev && abs < prev.abs) {
    day += 1
    abs += SEC_PER_DAY
  }
  if (prev && abs < prev.abs) {
    throw new TimetableError(
      'TimeOrderError',
      `${label ? label + ': ' : ''}時刻が前の駅より前になっています（${n.time} ${dayLabel(day)}）。` +
        `2日以上の日跨ぎは自動で判定しないため、日数を明示してください`,
      { time: n.time, day, abs, prevAbs: prev.abs, label },
    )
  }
  assertDayRange(day, label)
  return { time: n.time, day, abs }
}

/** day が 0〜DAY_MAX の整数か検証する */
export function assertDayRange(day: number, label = ''): void {
  if (!Number.isInteger(day) || day < 0 || day > DAY_MAX) {
    throw new TimetableError(
      'DayRangeError',
      `${label ? label + ': ' : ''}日数は 0〜${DAY_MAX} の整数で指定してください（${day}）`,
      { day, label },
    )
  }
}

export interface TimeInput {
  arr?: unknown
  dep?: unknown
  arrDay?: number | null
  depDay?: number | null
  label?: string
}

export interface ResolvedStopTime {
  arr: ResolvedTime
  dep: ResolvedTime
  /** 照合・整列に使う代表絶対秒（到着優先） */
  abs: number | null
}

/** lenientFormat のときに記録する、書式不正で時刻なし扱いにしたセル */
export interface TimeIssue {
  label: string
  field: 'arr' | 'dep'
  value: string
  message: string
}

export interface ResolveStopTimesOptions {
  /**
   * true: 書式不正の時刻を「時刻なし」として扱い issues に記録する。
   *   OCR 由来の系統表 JSON（壊れたセルが実在する）を CLI で取り込むためのモード。
   *   黙って捨てるのではなく issues に必ず出す。
   * false（既定）: ValidationError を投げる。API はこちら。
   * ※ 順序（TimeOrderError）と日数範囲（DayRangeError）は lenient でも投げる
   */
  lenientFormat?: boolean
  /**
   * 自動繰上げ（PLAN.md §3.2 (c)）の起点。
   * 列の先頭から確定する JSON 投入では不要（null 始まり）だが、
   * 列の途中に差し込む入力枠では「直前の停車行」を起点にしないと day が 0 に落ちる。
   */
  startCursor?: TimeCursor | null
}

/**
 * 停車列の時刻を先頭から順に確定する（PLAN.md §3.2 の 1〜7）。
 * 各行は arr → dep の順に確定し、同一行で dep < arr なら dep のみ翌日扱いになる
 * （resolveTime の自動繰上げがそのまま効く）。
 * @throws TimetableError('TimeOrderError' | 'DayRangeError' | 'ValidationError')
 */
export function resolveStopTimes(
  stops: TimeInput[],
  opts: ResolveStopTimesOptions = {},
): { times: ResolvedStopTime[]; issues: TimeIssue[] } {
  let cursor: TimeCursor | null = opts.startCursor ?? null
  const times: ResolvedStopTime[] = []
  const issues: TimeIssue[] = []

  const one = (raw: unknown, day: number | null | undefined, label: string, field: 'arr' | 'dep'): ResolvedTime => {
    try {
      return resolveTime(raw, day, cursor, label)
    } catch (e) {
      // 書式不正のみ、lenient では時刻なしに倒して記録する（順序・日数の誤りは倒さない）
      if (opts.lenientFormat && e instanceof TimetableError && e.name === 'ValidationError') {
        issues.push({ label, field, value: String(raw), message: e.message })
        return { time: null, day: 0, abs: null }
      }
      throw e
    }
  }

  for (const s of stops) {
    const label = s.label ?? ''
    const arr = one(s.arr, s.arrDay, label, 'arr')
    if (arr.abs != null) cursor = { abs: arr.abs, day: arr.day }
    const dep = one(s.dep, s.depDay, label, 'dep')
    if (dep.abs != null) cursor = { abs: dep.abs, day: dep.day }
    times.push({ arr, dep, abs: arr.abs ?? dep.abs })
  }
  return { times, issues }
}

// -------------------------
// 同一駅の複数回訪問（折り返し）
// -------------------------

/**
 * 便が同じ駅を2回以上通ることがある（連続しない）。実データの例:
 *   3075〜3070〜3081〜81: 名古屋タ → 稲沢(22:00) → 岐阜タ → **稲沢(23:44)** → 新所原
 *   5051:                名古屋タ(22:34) → 稲沢 → **名古屋タ(23:17)** → 米原
 * よって「駅が既にあるか」だけで重複を判定すると2回目の訪問を取りこぼす。
 *
 * 判定は **(駅, 絶対秒)** で行う:
 *   - 同じ駅で時刻がひとつでも一致 → 同じ訪問（重複行なので入れない）
 *     ・同一ファイルの再投入（冪等）
 *     ・ファイル跨ぎの境界駅（片方は到着だけ、他方は出発だけ。値は同じ）
 *     ・OCR由来の完全重複（例: 1090 の速星が同一時刻で2行）
 *   - 時刻が全く一致しない → 別の訪問なので行を分けて入れる
 */
export type VisitIndex = Map<number, number[]>

/** 既存行から (駅 → 絶対秒の一覧) を作る */
export function buildVisitIndex(
  rows: { stopId: number | null; arrivalTime: string | null; arrivalDay: number | null
          departureTime: string | null; departureDay: number | null }[],
): VisitIndex {
  const index: VisitIndex = new Map()
  for (const r of rows) {
    if (r.stopId == null) continue
    const list = index.get(r.stopId) ?? []
    const arr = toAbs(r.arrivalTime, r.arrivalDay)
    const dep = toAbs(r.departureTime, r.departureDay)
    if (arr != null) list.push(arr)
    if (dep != null) list.push(dep)
    index.set(r.stopId, list)
  }
  return index
}

/**
 * その駅・その時刻が既に入っているか（＝同じ訪問か）。
 * 時刻をひとつも持たない行は、駅の有無だけで判定する（比較材料が無いため）。
 */
export function isKnownVisit(index: VisitIndex, stopId: number, absList: number[]): boolean {
  const known = index.get(stopId)
  if (known === undefined) return false
  if (absList.length === 0) return true
  return absList.some((a) => known.includes(a))
}

/** 挿入した行を索引に足す（同一ファイル内の完全重複を弾くため） */
export function addVisit(index: VisitIndex, stopId: number, absList: number[]): void {
  const list = index.get(stopId) ?? []
  list.push(...absList)
  index.set(stopId, list)
}

// -------------------------
// dayShift（既存便への追記。PLAN.md §3.2）
// -------------------------

/** 共有駅の時刻許容差。これを超えてずれる駅があれば同一便とみなさない */
export const CONNECT_TOL_SEC = 30 * 60

export interface DayShiftResult {
  shift: number
  source: 'shared' | 'explicit' | 'zero'
  sharedCount: number
}

/**
 * 既存便へ追記する際の dayShift を決める。
 * 共有駅の absDiff が全点で同一シフト（±30分）に揃うことを要求し、
 * 揃わなければ DayShiftError、共有駅が0で明示も無ければ DayShiftRequiredError。
 *
 * @param existingAbs 既存便の stopId → 絶対秒
 * @param fileAbs     投入する側の stopId → 絶対秒
 */
export function resolveDayShift(
  existingAbs: Map<number, number>,
  fileAbs: Map<number, number>,
  explicitShift?: number | null,
): DayShiftResult {
  const diffs: { stopId: number; diff: number }[] = []
  for (const [stopId, abs] of fileAbs) {
    const e = existingAbs.get(stopId)
    if (e != null) diffs.push({ stopId, diff: e - abs })
  }

  if (explicitShift != null) {
    assertDayRange(explicitShift, 'dayShift')
    return { shift: explicitShift, source: 'explicit', sharedCount: diffs.length }
  }
  if (diffs.length === 0) {
    throw new TimetableError(
      'DayShiftRequiredError',
      '既存便と共有する駅が無いため始発日の差(dayShift)を決められません。dayShift を明示してください',
    )
  }
  const mean = diffs.reduce((a, b) => a + b.diff, 0) / diffs.length
  const shift = Math.round(mean / SEC_PER_DAY)
  const bad = diffs.filter((d) => Math.abs(d.diff - shift * SEC_PER_DAY) > CONNECT_TOL_SEC)
  if (bad.length > 0) {
    throw new TimetableError(
      'DayShiftError',
      `共有駅の時刻が既存便と一致しません（${bad.length}/${diffs.length} 駅がずれています）`,
      { shift, tolerance: CONNECT_TOL_SEC, mismatched: bad },
    )
  }
  assertDayRange(shift, 'dayShift')
  return { shift, source: 'shared', sharedCount: diffs.length }
}

// -------------------------
// 停留所名の名寄せ
// -------------------------

/**
 * 時刻表の略称 → 停留所マスタの正式名。
 * 例: '仙台駅' → '仙台'（地下鉄）/ 'UH青葉山' → 'ユニバーシティ・ハウス青葉山'（キャンパスバス）。
 * 出典側の表記が固まったら随時足す。
 */
export const STOP_ALIAS: Record<string, string> = {
}

/** 停留所名の候補を優先順に返す（そのまま → 個別辞書 → 一般規則） */
export function candidates(name: string): string[] {
  const c = [name]
  if (STOP_ALIAS[name]) c.push(STOP_ALIAS[name])
  // 出典により「仙台駅」「仙台駅前」と揺れるため、末尾の「駅」「駅前」を落とした形も試す
  if (name.endsWith('駅前')) c.push(name.slice(0, -2))
  if (name.endsWith('駅')) c.push(name.slice(0, -1))
  return [...new Set(c)]
}

/** 名寄せ結果。停留所マスタに無ければ formal を新規登録する側で使う */
export function resolveStopName(name: string, stopByName: Map<string, number>): {
  stopId: number | null
  formal: string
} {
  for (const cand of candidates(name)) {
    const id = stopByName.get(cand)
    if (id != null) return { stopId: id, formal: cand }
  }
  return { stopId: null, formal: STOP_ALIAS[name] ?? name }
}

// -------------------------
// 線区割当（複数線区マタギ）
// -------------------------

export interface LineAssignStop {
  stopId: number
  /** この駅が属する線区: lineId → lineStopId */
  lines: Map<number, number>
  /** 直前の「線区付き」駅。接続駅判定に使う */
  prevStopId: number | null
}

/** 接続駅（線区切替を許可する駅）の集合を作る */
export function buildConnSet(rows: { lineIdA: number; lineIdB: number; stopId: number }[]): Set<string> {
  return new Set(
    rows.map((r) => `${Math.min(r.lineIdA, r.lineIdB)}|${Math.max(r.lineIdA, r.lineIdB)}|${r.stopId}`),
  )
}

/** a線区とb線区が駅 sid で切替可能か */
export function isSwitchable(connSet: Set<string>, a: number, b: number, sid: number | null): boolean {
  if (sid == null) return false
  return connSet.has(`${Math.min(a, b)}|${Math.max(a, b)}|${sid}`)
}

/**
 * 停車列の線区経路を推定する（切替回数最小・切替は接続駅のみ）。
 * 線区を持たない駅は前の線区を素通しし、割当は null になる。
 *
 * @param tieBreakLine 同コストのとき優先する線区（CLI の --line 相当）
 * @returns 各 stop の割当線区（lineId | null）
 */
export function assignLines(
  stops: LineAssignStop[],
  connSet: Set<string>,
  tieBreakLine = 0,
): (number | null)[] {
  const INF = 1e9
  /** 接続駅が未登録の切替。他に経路が無い場合のみ選ばれるよう強いペナルティを付ける */
  const UNREGISTERED_SWITCH_COST = 100

  let prevDp: Map<number, { cost: number; prev: number | null }> | null = null
  const dpHistory: (Map<number, { cost: number; prev: number | null }> | null)[] = []

  for (const s of stops) {
    if (!s.lines.size) {
      dpHistory.push(null)
      continue
    }
    const dp = new Map<number, { cost: number; prev: number | null }>()
    for (const lid of s.lines.keys()) {
      if (!prevDp) {
        dp.set(lid, { cost: 0, prev: null })
        continue
      }
      let best = { cost: INF, prev: null as number | null }
      for (const [plid, pe] of prevDp) {
        let cost: number
        if (plid === lid) cost = pe.cost
        else if (isSwitchable(connSet, plid, lid, s.prevStopId) || isSwitchable(connSet, plid, lid, s.stopId)) {
          cost = pe.cost + 1
        } else cost = pe.cost + UNREGISTERED_SWITCH_COST
        // 同コストなら線区維持を優先
        if (cost < best.cost || (cost === best.cost && plid === lid)) best = { cost, prev: plid }
      }
      dp.set(lid, best)
    }
    dpHistory.push(dp)
    prevDp = dp
  }

  const out: (number | null)[] = new Array(stops.length).fill(null)
  let cur: number | null = null
  if (prevDp) {
    let bestCost = INF
    for (const [lid, e] of prevDp) {
      if (e.cost < bestCost || (e.cost === bestCost && lid === tieBreakLine)) {
        bestCost = e.cost
        cur = lid
      }
    }
  }
  for (let i = stops.length - 1; i >= 0; i--) {
    const dp = dpHistory[i]
    if (!dp || cur == null) {
      out[i] = null
      continue
    }
    out[i] = cur
    cur = dp.get(cur)?.prev ?? cur
  }
  return out
}

// -------------------------
// stop_sequence の再採番（PLAN.md §3.4）
// -------------------------

export interface SequenceRow {
  id: number
  arrival_time: string | null
  arrival_day: number | null
  departure_time: string | null
  departure_day: number | null
}

/**
 * 停車行を絶対秒の昇順に並べ、新しい stop_sequence の順に id を返す。
 * 同秒なら到着を持つ行が先（出発だけの行が後ろ）、なお同着なら元の並びを保つ。
 * DB を持たない CLI からも使えるよう純粋関数として切り出してある。
 */
export function sortForResequence(rows: SequenceRow[]): number[] {
  return rows
    .map((r, i) => ({
      id: r.id,
      abs: toAbs(r.arrival_time, r.arrival_day) ?? toAbs(r.departure_time, r.departure_day) ?? 0,
      hasArr: r.arrival_time != null ? 0 : 1,
      order: i,
    }))
    .sort((a, b) => a.abs - b.abs || a.hasArr - b.hasArr || a.order - b.order)
    .map((r) => r.id)
}

/**
 * 便の全停車行を絶対秒の昇順で 1 から振り直す。
 * stop_sequence を入力に持たせない代わりに、投入・挿入のたびに必ずこれを呼ぶ。
 * 途中駅を後から足しても末尾に付かず正しい位置に入ることを、これが構造的に保証する。
 *
 * 同秒の場合は到着を持つ行を先に置き（＝出発だけの行が後ろ）、
 * なお同着なら既存の並び（id 昇順）を保つ。
 *
 * @returns 振り直した行数
 */
export async function resequence(tx: DbLike, tripId: number): Promise<number> {
  const [rows] = (await tx.execute(
    sql`SELECT id, arrival_time, arrival_day, departure_time, departure_day
        FROM trip_timetable WHERE trip_id = ${tripId}`,
  )) as unknown as [SequenceRow[], unknown]

  const ordered = sortForResequence(rows)
  for (let i = 0; i < ordered.length; i++) {
    await tx.execute(sql`UPDATE trip_timetable SET stop_sequence = ${i + 1} WHERE id = ${ordered[i]}`)
  }
  return ordered.length
}

// -------------------------
// 便サマリ（/duplicates と plan の候補表示で共用）
// -------------------------

export interface TripSummary {
  stopCount: number
  fromName: string | null
  toName: string | null
  fromTime: string | null
  toTime: string | null
}

/** stop_sequence 昇順の停車列から、始発／終着のサマリを組み立てる */
export function summarizeStops(
  stops: { stopName: string | null; arrivalTime: string | null; departureTime: string | null }[],
): TripSummary {
  const first = stops[0]
  const last = stops[stops.length - 1]
  return {
    stopCount: stops.length,
    fromName: first?.stopName ?? null,
    toName: last?.stopName ?? null,
    fromTime: first?.departureTime ?? first?.arrivalTime ?? null,
    toTime: last?.arrivalTime ?? last?.departureTime ?? null,
  }
}

// -------------------------
// JSON 投入（plan / apply）— PLAN.md §3 / §4
// -------------------------

/** DB から読む参照データ。plan と apply で共用する */
interface RefData {
  stopByName: Map<string, number>
  stopNameById: Map<number, string>
  /** stopId → Map(lineId → lineStopId) */
  lsByStop: Map<number, Map<number, number>>
  connSet: Set<string>
}

async function loadRefData(tx: DbLike): Promise<RefData> {
  const stopRows = await tx
    .select({ stopId: stops.stopId, stopName: stops.stopName })
    .from(stops)
  const lsRows = await tx
    .select({ lineStopId: lineStops.lineStopId, lineId: lineStops.lineId, stopId: lineStops.stopId })
    .from(lineStops)
  const connRows = await tx
    .select({ lineIdA: lineConnections.lineIdA, lineIdB: lineConnections.lineIdB, stopId: lineConnections.stopId })
    .from(lineConnections)

  const lsByStop = new Map<number, Map<number, number>>()
  for (const r of lsRows) {
    if (r.stopId == null) continue
    if (!lsByStop.has(r.stopId)) lsByStop.set(r.stopId, new Map())
    lsByStop.get(r.stopId)!.set(r.lineId, r.lineStopId)
  }
  return {
    stopByName: new Map(stopRows.map((r) => [r.stopName, r.stopId])),
    stopNameById: new Map(stopRows.map((r) => [r.stopId, r.stopName])),
    lsByStop,
    connSet: buildConnSet(connRows),
  }
}

/** ドキュメントの形を検証する。replace は CLI 限定なのでここで弾く（PLAN.md §3.3） */
function validateDocument(doc: TimetableDocument): void {
  if (doc?.format !== TIMETABLE_DOC_FORMAT) {
    throw new TimetableError('ValidationError', `format は "${TIMETABLE_DOC_FORMAT}" である必要があります`)
  }
  if (!doc.revisionCode?.trim()) throw new TimetableError('ValidationError', 'revisionCode は必須です')
  if (!Array.isArray(doc.trips) || doc.trips.length === 0) {
    throw new TimetableError('ValidationError', 'trips が空です')
  }
  for (const t of doc.trips) {
    if (!t.tripNo?.toString().trim()) throw new TimetableError('ValidationError', 'tripNo は必須です')
    const mode = t.mode ?? doc.defaults?.mode ?? 'insert'
    if (String(mode) === 'replace') {
      throw new TimetableError(
        'ValidationError',
        `${t.tripNo}: replace は CLI 限定です（import_timetable.mjs --replace を使ってください）`,
      )
    }
    if (!IMPORT_MODES.includes(mode as ImportMode)) {
      throw new TimetableError('ValidationError', `${t.tripNo}: mode は ${IMPORT_MODES.join(' / ')} のいずれかです`)
    }
    if (!Array.isArray(t.stops) || t.stops.length === 0) {
      throw new TimetableError('ValidationError', `${t.tripNo}: stops が空です`)
    }
    for (const s of t.stops) {
      if (s.stopId == null && !s.stop?.trim()) {
        throw new TimetableError('ValidationError', `${t.tripNo}: stop には stop か stopId が必要です`)
      }
      if (s.type != null && !STOP_TYPES.includes(s.type)) {
        throw new TimetableError('ValidationError', `${t.tripNo}: type は ${STOP_TYPES.join(' / ')} のいずれかです`)
      }
    }
  }
}

/** 停車行の停留所名表示（エラーメッセージ用） */
function stopLabel(s: TimetableDocStop, ref: RefData): string {
  if (s.stop?.trim()) return s.stop.trim()
  return (s.stopId != null ? ref.stopNameById.get(s.stopId) : null) ?? `#${s.stopId}`
}

/** "通過" なら pass、指定があればそれ、無ければ stop */
function stopTypeOf(s: TimetableDocStop): string {
  if (s.type) return s.type
  return s.arr === '通過' || s.dep === '通過' ? 'pass' : 'stop'
}

interface PreparedStop {
  stopId: number | null
  formal: string
  input: string
  lines: Map<number, number>
  prevStopId: number | null
  arr: ResolvedTime
  dep: ResolvedTime
  abs: number | null
  stopType: string
  lineIdHint: number | null
}

/** 1便ぶんの停車列を、時刻確定＋駅解決した形に整える */
function prepareTrip(trip: TimetableDocTrip, ref: RefData): PreparedStop[] {
  const { times } = resolveStopTimes(
    trip.stops.map((s) => ({
      arr: s.arr, dep: s.dep, arrDay: s.arrDay, depDay: s.depDay,
      label: `${trip.tripNo} ${stopLabel(s, ref)}`,
    })),
  )
  const out: PreparedStop[] = []
  let prevStopWithLine: number | null = null
  for (let i = 0; i < trip.stops.length; i++) {
    const s = trip.stops[i]
    const input = s.stop?.trim() ?? ''
    let stopId: number | null = s.stopId ?? null
    let formal = input
    if (stopId == null) {
      const hit = resolveStopName(input, ref.stopByName)
      stopId = hit.stopId
      formal = hit.formal
    } else {
      if (!ref.stopNameById.has(stopId)) {
        throw new TimetableError('ValidationError', `${trip.tripNo}: stopId ${stopId} は停留所マスタにありません`)
      }
      formal = ref.stopNameById.get(stopId)!
    }
    out.push({
      stopId, formal, input: input || formal,
      lines: stopId != null ? (ref.lsByStop.get(stopId) ?? new Map()) : new Map(),
      prevStopId: prevStopWithLine,
      arr: times[i].arr, dep: times[i].dep, abs: times[i].abs,
      stopType: stopTypeOf(s),
      lineIdHint: s.lineId ?? null,
    })
    if (stopId != null && (ref.lsByStop.get(stopId)?.size ?? 0) > 0) prevStopWithLine = stopId
  }
  assertOriginTerminalPosition(trip.tripNo, out)
  return out
}

/** origin は先頭、terminal は末尾でなければならない（PLAN.md §3.2 の 7） */
function assertOriginTerminalPosition(tripNo: string, stops: PreparedStop[]): void {
  const originIdx = stops.findIndex((s) => s.stopType === 'origin')
  if (originIdx > 0) {
    throw new TimetableError('ValidationError', `${tripNo}: origin(${stops[originIdx].formal}) が先頭ではありません`)
  }
  const terminalIdx = stops.findIndex((s) => s.stopType === 'terminal')
  if (terminalIdx >= 0 && terminalIdx !== stops.length - 1) {
    throw new TimetableError('ValidationError', `${tripNo}: terminal(${stops[terminalIdx].formal}) が末尾ではありません`)
  }
}

/** 停車列に線区を割り当てる。stop.lineId の明示があればそれを優先する */
function assignPreparedLines(prepared: PreparedStop[], ref: RefData, tieBreak: number): (number | null)[] {
  const assigned = assignLines(
    prepared.map((s) => ({ stopId: s.stopId ?? -1, lines: s.lines, prevStopId: s.prevStopId })),
    ref.connSet,
    tieBreak,
  )
  return assigned.map((a, i) => prepared[i].lineIdHint ?? a)
}

/** 既存便の stopId → 絶対秒 */
async function loadExistingAbs(tx: DbLike, tripId: number): Promise<Map<number, number>> {
  const rows = await tx
    .select({
      stopId: tripTimetable.stopId,
      arrivalTime: tripTimetable.arrivalTime, arrivalDay: tripTimetable.arrivalDay,
      departureTime: tripTimetable.departureTime, departureDay: tripTimetable.departureDay,
    })
    .from(tripTimetable)
    .where(eq(tripTimetable.tripId, tripId))
  const m = new Map<number, number>()
  for (const r of rows) {
    if (r.stopId == null) continue
    const abs = toAbs(r.arrivalTime, r.arrivalDay) ?? toAbs(r.departureTime, r.departureDay)
    if (abs != null) m.set(r.stopId, abs)
  }
  return m
}

/** 同一(便名, 改正)の既存便を、区間サマリと接続判定つきで返す */
async function loadCandidates(
  tx: DbLike, tripNo: string, revisionId: number, fileAbs: Map<number, number>,
): Promise<ImportCandidate[]> {
  const rows = await tx
    .select({ tripId: trips.tripId, tripType: trips.tripType, lineId: trips.lineId, isActive: trips.isActive })
    .from(trips)
    .where(and(eq(trips.tripNo, tripNo), eq(trips.revisionId, revisionId)))
    .orderBy(trips.tripId)
  if (rows.length === 0) return []

  const ids = rows.map((r) => r.tripId)
  const stopRows = await tx
    .select({
      tripId: tripTimetable.tripId,
      stopName: stops.stopName,
      arrivalTime: tripTimetable.arrivalTime,
      departureTime: tripTimetable.departureTime,
    })
    .from(tripTimetable)
    .leftJoin(stops, eq(stops.stopId, tripTimetable.stopId))
    .where(inArray(tripTimetable.tripId, ids))
    .orderBy(tripTimetable.tripId, tripTimetable.stopSequence)

  const byTrip = new Map<number, typeof stopRows>()
  for (const s of stopRows) {
    if (!byTrip.has(s.tripId)) byTrip.set(s.tripId, [])
    byTrip.get(s.tripId)!.push(s)
  }

  const out: ImportCandidate[] = []
  for (const r of rows) {
    const existingAbs = await loadExistingAbs(tx, r.tripId)
    let connects = false
    let dayShift: number | null = null
    try {
      // 接続判定は「推奨」の材料であって決定ではない（決定はユーザー）
      const res = resolveDayShift(existingAbs, fileAbs)
      connects = true
      dayShift = res.shift
    } catch (e) {
      if (!(e instanceof TimetableError)) throw e
    }
    out.push({
      tripId: r.tripId, tripType: r.tripType, lineId: r.lineId, isActive: !!r.isActive,
      ...summarizeStops(byTrip.get(r.tripId) ?? []),
      connects, dayShift,
    })
  }
  return out
}

/** 表示用の時刻行（確定後の time と day を全 stop 分返す。dayShift 適用後） */
function toResolvedTimeRows(prepared: PreparedStop[], dayShift: number): ResolvedTimeRow[] {
  return prepared.map((s) => {
    const shown = s.arr.time != null ? s.arr : s.dep
    return {
      stop: s.formal,
      arr: s.arr.time,
      arrDay: s.arr.time != null ? s.arr.day + dayShift : null,
      dep: s.dep.time,
      depDay: s.dep.time != null ? s.dep.day + dayShift : null,
      absArr: s.arr.abs != null ? s.arr.abs + dayShift * 86400 : null,
      absDep: s.dep.abs != null ? s.dep.abs + dayShift * 86400 : null,
      label: shown.time != null ? `${dayLabel(shown.day + dayShift)} ${shown.time.slice(0, 5)}` : '—',
    }
  })
}

/** 割当線区のうち最も多いもの（代表線区 trips.line_id） */
function mostFrequentLine(assigned: (number | null)[]): number | null {
  const count = new Map<number, number>()
  for (const a of assigned) if (a != null) count.set(a, (count.get(a) ?? 0) + 1)
  return [...count.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null
}

/** mysql2 の INSERT 結果から insertId を取り出す */
function insertId(result: unknown): number {
  return (result as { insertId: number }).insertId
}

/** 投入先の決定に必要な、1便ぶんの中間状態 */
interface TripContext {
  mode: ImportMode
  prepared: PreparedStop[]
  assigned: (number | null)[]
  fileAbs: Map<number, number>
}

function buildTripContext(trip: TimetableDocTrip, doc: TimetableDocument, ref: RefData): TripContext {
  const mode: ImportMode = (trip.mode ?? doc.defaults?.mode ?? 'insert') as ImportMode
  const prepared = prepareTrip(trip, ref)
  const assigned = assignPreparedLines(prepared, ref, trip.lineId ?? 0)
  const fileAbs = new Map<number, number>()
  for (const s of prepared) if (s.stopId != null && s.abs != null) fileAbs.set(s.stopId, s.abs)
  return { mode, prepared, assigned, fileAbs }
}

/**
 * 投入計画を作る（DB 書き込みなし）。
 * 候補が2本以上の便は autoResolution=null になり、apply には resolutions が必須になる。
 */
export async function planImport(tx: DbLike, doc: TimetableDocument): Promise<ImportPlan> {
  validateDocument(doc)
  const [rev] = await tx
    .select({ revisionId: timetableRevisions.revisionId })
    .from(timetableRevisions)
    .where(eq(timetableRevisions.revisionCode, doc.revisionCode.trim()))
    .limit(1)
  if (!rev) throw new TimetableError('ValidationError', `改正コード "${doc.revisionCode}" は登録されていません`)

  const ref = await loadRefData(tx)
  const resolvedStops = new Map<string, { formal: string; stopId: number }>()
  const autoCreate = new Map<string, string>()
  const tripPlans: ImportTripPlan[] = []
  const needsResolution: string[] = []

  for (const trip of doc.trips) {
    const { mode, prepared, assigned, fileAbs } = buildTripContext(trip, doc, ref)

    for (const s of prepared) {
      if (s.stopId != null) resolvedStops.set(s.input, { formal: s.formal, stopId: s.stopId })
      else autoCreate.set(s.input, s.formal)
    }

    const candidates = mode === 'create' ? [] : await loadCandidates(tx, trip.tripNo, rev.revisionId, fileAbs)
    const connected = candidates.filter((c) => c.connects)
    const recommendedTripId = connected.length === 1 ? connected[0].tripId : null

    let autoResolution: ImportResolution | null = null
    if (trip.target?.tripId != null) {
      autoResolution = { tripNo: trip.tripNo, action: 'useExisting', tripId: trip.target.tripId }
    } else if (mode === 'create' || candidates.length === 0) {
      autoResolution = { tripNo: trip.tripNo, action: 'create' }
    } else if (candidates.length === 1 && candidates[0].connects) {
      // 既存1本かつ時刻が噛み合う（＝同一便の更新）ときだけ自動で統合する
      autoResolution = { tripNo: trip.tripNo, action: 'useExisting', tripId: candidates[0].tripId }
    } else {
      // 便名は一致するが時刻が噛み合わない（＝別便の可能性）／2本以上 は必ずユーザーに選ばせる。
      // これにより「別便が同一便名」のとき、既存へ黙って統合されて壊れる事故を防ぐ。
      needsResolution.push(trip.tripNo)
    }

    // diff と dayShift は投入先が確定している場合のみ実値を出す
    let insert = prepared.filter((s) => s.stopId != null).length
    let skipExisting = 0
    let dayShift = 0
    let dayShiftSource: 'shared' | 'explicit' | 'zero' = 'zero'
    if (autoResolution?.action === 'useExisting') {
      const existingAbs = await loadExistingAbs(tx, autoResolution.tripId!)
      const shift = resolveDayShift(existingAbs, fileAbs, trip.dayShift)
      dayShift = shift.shift
      dayShiftSource = shift.source
      skipExisting = prepared.filter((s) => s.stopId != null && existingAbs.has(s.stopId)).length
      insert -= skipExisting
    }

    tripPlans.push({
      tripNo: trip.tripNo, mode, candidates, recommendedTripId, autoResolution,
      diff: { insert, skipExisting, assignedLines: [...new Set(assigned.filter((a): a is number => a != null))] },
      dayShift, dayShiftSource,
      resolvedTimes: toResolvedTimeRows(prepared, dayShift),
    })
  }

  return {
    revisionId: rev.revisionId,
    stops: {
      resolved: [...resolvedStops].map(([input, v]) => ({ input, formal: v.formal, stopId: v.stopId })),
      autoCreate: [...autoCreate].map(([input, formal]) => ({ input, formal })),
      unresolved: [],
    },
    trips: tripPlans,
    needsResolution,
  }
}

/**
 * 投入を実行する。呼び出し側でトランザクションに包むこと。
 * 未解決（候補2本以上かつ resolutions 未指定）の便が1件でもあれば AmbiguousTripError を投げ、
 * 何も書き込まない。
 */
export async function applyImport(
  tx: DbLike, doc: TimetableDocument, resolutions: ImportResolution[] = [],
): Promise<ImportApplyResult> {
  const plan = await planImport(tx, doc)
  const byNo = new Map(resolutions.map((r) => [r.tripNo, r]))

  const unresolved = plan.needsResolution.filter((no) => !byNo.has(no))
  if (unresolved.length > 0) {
    throw new TimetableError(
      'AmbiguousTripError',
      `投入先が確定していない便があります: ${unresolved.join(', ')}`,
      { needsResolution: plan.trips.filter((t) => unresolved.includes(t.tripNo)) },
    )
  }

  const ref = await loadRefData(tx)
  const result: ImportApplyResult = {
    createdTrips: [], updatedTrips: [], createdStops: [], insertedStops: 0, resequenced: [],
  }

  // 未登録駅を座標なしで作る（要 OSM 座標付与。plan の autoCreate で事前に見えている）
  for (const { formal } of plan.stops.autoCreate) {
    if (ref.stopByName.has(formal)) continue
    const [ins] = await tx.insert(stops).values({ stopName: formal, stopLat: null, stopLon: null })
    const sid = insertId(ins)
    ref.stopByName.set(formal, sid)
    ref.stopNameById.set(sid, formal)
    ref.lsByStop.set(sid, new Map())
    result.createdStops.push({ formal, stopId: sid })
  }

  for (const trip of doc.trips) {
    // 駅を作った後なので、ここでの prepare は全駅が解決済みになる
    const { mode, prepared, assigned, fileAbs } = buildTripContext(trip, doc, ref)
    const planned = plan.trips.find((t) => t.tripNo === trip.tripNo)!
    const decided = byNo.get(trip.tripNo) ?? planned.autoResolution!

    let tripId: number
    let dayShift = 0
    if (decided.action === 'create') {
      const [ins] = await tx.insert(trips).values({
        tripNo: trip.tripNo,
        tripType: (trip.tripType ?? doc.defaults?.tripType ?? 'freight') || null,
        lineId: trip.lineId ?? mostFrequentLine(assigned),
        revisionId: plan.revisionId,
        serviceDate: trip.serviceDate ?? doc.defaults?.serviceDate ?? null,
        isActive: trip.isActive ?? true,
      })
      tripId = insertId(ins)
      result.createdTrips.push({ tripNo: trip.tripNo, tripId })
    } else {
      tripId = decided.tripId!
      const [exists] = await tx.select({ tripId: trips.tripId }).from(trips)
        .where(eq(trips.tripId, tripId)).limit(1)
      if (!exists) throw new TimetableError('ValidationError', `${trip.tripNo}: tripId ${tripId} は存在しません`)
      const existingAbs = await loadExistingAbs(tx, tripId)
      dayShift = resolveDayShift(existingAbs, fileAbs, trip.dayShift).shift
      void mode
    }

    // 同じ駅・同じ時刻なら同じ訪問としてスキップ（冪等）。
    // 時刻が違えば折り返しの別訪問なので行を分けて入れる
    const existingRows = await tx
      .select({
        stopId: tripTimetable.stopId,
        arrivalTime: tripTimetable.arrivalTime, arrivalDay: tripTimetable.arrivalDay,
        departureTime: tripTimetable.departureTime, departureDay: tripTimetable.departureDay,
      })
      .from(tripTimetable)
      .where(eq(tripTimetable.tripId, tripId))
    const visits = buildVisitIndex(existingRows)

    let inserted = 0
    let skipped = 0
    for (let i = 0; i < prepared.length; i++) {
      const s = prepared[i]
      if (s.stopId == null) continue
      const absList = [
        s.arr.abs != null ? s.arr.abs + dayShift * SEC_PER_DAY : null,
        s.dep.abs != null ? s.dep.abs + dayShift * SEC_PER_DAY : null,
      ].filter((v): v is number => v != null)
      if (isKnownVisit(visits, s.stopId, absList)) { skipped++; continue }
      const lineId = assigned[i]
      await tx.insert(tripTimetable).values({
        tripId,
        lineStopId: lineId != null ? (ref.lsByStop.get(s.stopId)?.get(lineId) ?? null) : null,
        stopId: s.stopId,
        stopSequence: 900000 + i, // 仮値。直後の resequence で時刻順に振り直す
        arrivalTime: s.arr.time,
        arrivalDay: s.arr.time != null ? s.arr.day + dayShift : 0,
        departureTime: s.dep.time,
        departureDay: s.dep.time != null ? s.dep.day + dayShift : 0,
        stopType: s.stopType,
      })
      addVisit(visits, s.stopId, absList)
      inserted++
    }
    result.insertedStops += inserted
    if (decided.action === 'useExisting') {
      result.updatedTrips.push({ tripNo: trip.tripNo, tripId, inserted, skipped })
    }
    await resequence(tx, tripId)
    result.resequenced.push(tripId)
  }
  return result
}

// -------------------------
// 入力枠からの一括挿入（PLAN.md §5.5 / API.md §4）
// -------------------------

export interface BulkStopInput {
  stopId: number
  lineStopId?: number | null
  arrivalTime?: string | null
  arrivalDay?: number | null
  departureTime?: string | null
  departureDay?: number | null
  stopType?: string
  /**
   * この駅が入る位置の直前の停車行（trip_timetable.id）。gaps の `afterStopId` をそのまま渡す。
   * day を省略したときの自動繰上げの起点になる。
   * 省略した場合、day も省略されていると DayAnchorRequiredError（列の途中では day を推測しない）。
   */
  afterStopId?: number | null
}

export interface BulkInsertResult {
  inserted: number
  skipped: number
  ignored: number
  resequenced: boolean
}

/**
 * 入力枠に入力された駅をまとめて挿入する。
 * - 時刻・day の解釈と検証は resolveStopTimes（＝ JSON 投入と同一の規則）を通す
 * - day 未指定なら、挿入位置の直前行の abs を起点に自動繰上げする
 * - arr / dep がともに空の行は挿入しない（時刻を持たない停車行は在線計算で無意味）
 * - 既にその駅がある行はスキップ（冪等）
 * - 挿入後に stop_sequence を絶対秒順で再採番する
 *
 * 呼び出し側でトランザクションに包むこと。1件でも検証に失敗したら例外を投げ、何も挿入しない。
 */
export async function bulkInsertStops(
  tx: DbLike, tripId: number, inputs: BulkStopInput[],
): Promise<BulkInsertResult> {
  const existingRows = await tx
    .select({
      id: tripTimetable.id,
      stopId: tripTimetable.stopId,
      arrivalTime: tripTimetable.arrivalTime, arrivalDay: tripTimetable.arrivalDay,
      departureTime: tripTimetable.departureTime, departureDay: tripTimetable.departureDay,
    })
    .from(tripTimetable)
    .where(eq(tripTimetable.tripId, tripId))
    .orderBy(tripTimetable.stopSequence)
  if (existingRows.length === 0 && inputs.length === 0) {
    return { inserted: 0, skipped: 0, ignored: 0, resequenced: false }
  }

  const visits = buildVisitIndex(existingRows)
  const existingAbsList = existingRows
    .map((r) => toAbs(r.arrivalTime, r.arrivalDay) ?? toAbs(r.departureTime, r.departureDay))
    .filter((v): v is number => v != null)
    .sort((a, b) => a - b)

  // 時刻がまったく無い行は挿入しない
  const usable: BulkStopInput[] = []
  let ignored = 0
  for (const s of inputs) {
    const hasTime = (s.arrivalTime != null && String(s.arrivalTime).trim() !== '')
      || (s.departureTime != null && String(s.departureTime).trim() !== '')
    if (!hasTime) { ignored++; continue }
    usable.push(s)
  }

  // 入力枠は列の途中に出るため、自動繰上げの起点は「その枠の直前の停車行(afterStopId)」。
  // 列の先頭から確定する JSON 投入と違い、起点を与えないと day が 0 に落ちて範囲外になる。
  // 同じ afterStopId を共有する行はひとつの並びとして順に確定する（枠内の2駅目は1駅目を起点にする）。
  const anchorById = new Map(existingRows.map((r) => [r.id, r]))
  const times: ResolvedStopTime[] = new Array(usable.length)
  let group: { anchor: number | null | undefined; idx: number[] } | null = null
  const flushGroup = () => {
    if (!group) return
    const rows = group.idx.map((i) => usable[i])
    // 起点: アンカー行の「出発（無ければ到着）」。列の途中に差し込む枠の直前行にあたる
    let startCursor: TimeCursor | null = null
    if (group.anchor != null) {
      const a = anchorById.get(group.anchor)
      if (!a) {
        throw new TimetableError('ValidationError', `afterStopId=${group.anchor} はこの便の停車行ではありません`)
      }
      const abs = toAbs(a.departureTime, a.departureDay) ?? toAbs(a.arrivalTime, a.arrivalDay)
      const day = a.departureTime != null ? a.departureDay : a.arrivalDay
      if (abs != null) startCursor = { abs, day: day ?? 0 }
    }
    // 起点も day の明示も無い行は、列のどこに入るか決められないので推測しない
    if (startCursor == null) {
      for (const r of rows) {
        const needsArrDay = r.arrivalTime != null && String(r.arrivalTime).trim() !== '' && r.arrivalDay == null
        const needsDepDay = r.departureTime != null && String(r.departureTime).trim() !== '' && r.departureDay == null
        if (needsArrDay || needsDepDay) {
          throw new TimetableError(
            'DayAnchorRequiredError',
            `stopId=${r.stopId}: 列の途中に入る駅の日数は推測しません。` +
              `afterStopId（枠の直前の停車行）を渡すか、日数を明示してください`,
            { stopId: r.stopId },
          )
        }
      }
    }
    const { times: resolved } = resolveStopTimes(
      rows.map((s) => ({
        arr: s.arrivalTime, dep: s.departureTime,
        arrDay: s.arrivalDay, depDay: s.departureDay,
        label: `stopId=${s.stopId}`,
      })),
      { startCursor },
    )
    group.idx.forEach((origIdx, k) => { times[origIdx] = resolved[k] })
    group = null
  }
  for (let i = 0; i < usable.length; i++) {
    const anchor = usable[i].afterStopId
    if (group && group.anchor !== anchor) flushGroup()
    if (!group) group = { anchor, idx: [] }
    group.idx.push(i)
  }
  flushGroup()

  let inserted = 0
  let skipped = 0
  for (let i = 0; i < usable.length; i++) {
    const s = usable[i]
    const t = times[i]
    // 同じ駅でも時刻が違えば折り返しの別訪問として入れる
    const absList = [t.arr.abs, t.dep.abs].filter((v): v is number => v != null)
    if (isKnownVisit(visits, s.stopId, absList)) { skipped++; continue }
    const abs = t.abs
    if (abs != null) assertWithinNeighbours(abs, existingAbsList, s.stopId)
    await tx.insert(tripTimetable).values({
      tripId,
      lineStopId: s.lineStopId ?? null,
      stopId: s.stopId,
      stopSequence: 900000 + i, // 仮値。直後の resequence で時刻順に振り直す
      arrivalTime: t.arr.time,
      arrivalDay: t.arr.time != null ? t.arr.day : 0,
      departureTime: t.dep.time,
      departureDay: t.dep.time != null ? t.dep.day : 0,
      stopType: s.stopType || 'stop',
    })
    addVisit(visits, s.stopId, absList)
    inserted++
  }
  if (inserted > 0) await resequence(tx, tripId)
  return { inserted, skipped, ignored, resequenced: inserted > 0 }
}

/**
 * 入力された時刻が、既存の停車列の範囲から外れていないかを確認する。
 * 既存の最早より前・最遅より後に入る場合は、始発/終着の付け替えになるため拒否する
 * （入力枠は「既存の2駅の間」に出すものなので、範囲外は入力ミスとみなす）。
 */
function assertWithinNeighbours(abs: number, existingAbsList: number[], stopId: number): void {
  if (existingAbsList.length === 0) return
  const min = existingAbsList[0]
  const max = existingAbsList[existingAbsList.length - 1]
  if (abs < min || abs > max) {
    throw new TimetableError(
      'TimeOrderError',
      `stopId=${stopId}: 入力した時刻が既存の停車列の範囲外です（既存: ${secToLabel(min)}〜${secToLabel(max)}）`,
      { abs, min, max, stopId },
    )
  }
}

/** 絶対秒を "翌 01:23" 形式にする（エラーメッセージ用） */
function secToLabel(abs: number): string {
  const day = Math.floor(abs / 86400)
  const rest = abs - day * 86400
  const hh = String(Math.floor(rest / 3600)).padStart(2, '0')
  const mm = String(Math.floor((rest % 3600) / 60)).padStart(2, '0')
  return `${dayLabel(day)} ${hh}:${mm}`
}
