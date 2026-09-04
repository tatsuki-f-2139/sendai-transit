// apps/api/src/services/mergeTrips.ts — 分割された同一便名の2便を1つに結合する。
// CLI 版 scripts/timetable/merge_trips.mjs と同一仕様を TS 化し、Web API から呼べるようにしたもの。
//
// 結合仕様:
//   - 共有駅の絶対時刻で mergeId 側の始発日差 shift を推定して整列（無ければ keep の後続と仮定）
//   - 同一駅の重複行は keep 側を優先して破棄（重複しない駅のみ採用）
//   - 結合後、最早stopが day0 になるよう全 day を再基準化し、絶対時刻順に stop_sequence を振り直す
//   - 代表線区(line_id)を停車の最多線区で再設定
import { sql } from 'drizzle-orm'
import type { DB } from '../db/index'

/** db.transaction のコールバック引数（トランザクション実行子）の型 */
type Tx = Parameters<Parameters<DB['transaction']>[0]>[0]

interface TtRow {
  id: number
  stop_id: number | null
  line_stop_id: number | null
  arrival_time: string | null
  arrival_day: number
  departure_time: string | null
  departure_day: number
  stop_name: string | null
}

/** 結合結果サマリ */
export interface MergeResult {
  keepId: number
  mergeId: number
  moved: number   // keep へ移動した停留所数
  dropped: number // 重複で破棄した停留所数
  total: number   // 結合後の総停留所数
  shift: number   // merge 側に適用した始発日差（日）
  repLineId: number | null
}

const toAbs = (time: string | null, day: number): number | null => {
  if (time == null) return null
  const [h, m, s] = String(time).split(':').map(Number)
  return h * 3600 + m * 60 + (s || 0) + (day || 0) * 86400
}
const rowAbs = (r: TtRow) => toAbs(r.arrival_time, r.arrival_day) ?? toAbs(r.departure_time, r.departure_day)

async function loadRows(tx: Tx, tripId: number): Promise<TtRow[]> {
  const [rows] = (await tx.execute(sql`
    SELECT tt.id, tt.stop_id, tt.line_stop_id, tt.arrival_time, tt.arrival_day,
           tt.departure_time, tt.departure_day, s.stop_name
      FROM trip_timetable tt LEFT JOIN stops s ON s.stop_id = tt.stop_id
     WHERE tt.trip_id = ${tripId} ORDER BY tt.stop_sequence`)) as unknown as [TtRow[], unknown]
  return rows
}

/**
 * mergeId を keepId に結合し、mergeId 便を削除する。呼び出し側でトランザクションを張ること。
 * @throws keep/merge が存在しない、または同一 ID の場合
 */
export async function mergeTrips(tx: Tx, keepId: number, mergeId: number): Promise<MergeResult> {
  if (!keepId || !mergeId || keepId === mergeId) throw new Error('別々の便IDを指定してください')

  const [existRows] = (await tx.execute(
    sql`SELECT trip_id FROM trips WHERE trip_id IN (${keepId}, ${mergeId})`,
  )) as unknown as [{ trip_id: number }[], unknown]
  const existing = new Set(existRows.map((r) => r.trip_id))
  if (!existing.has(keepId) || !existing.has(mergeId)) throw new Error('指定した便が見つかりません')

  const keepRows = await loadRows(tx, keepId)
  const mergeRows = await loadRows(tx, mergeId)

  const keepStops = new Set<number | null>(keepRows.map((r) => r.stop_id))
  const keepAbsByStop = new Map<number, number>()
  let keepMaxAbs: number | null = null
  for (const r of keepRows) {
    const a = rowAbs(r)
    if (a == null || r.stop_id == null) continue
    keepAbsByStop.set(r.stop_id, a)
    if (keepMaxAbs == null || a > keepMaxAbs) keepMaxAbs = a
  }

  // merge 側の始発日差 shift を決める
  let shift = 0
  const shared = mergeRows.filter((r) => r.stop_id != null && keepAbsByStop.has(r.stop_id) && rowAbs(r) != null)
  if (shared.length) {
    const diffs = shared.map((r) => keepAbsByStop.get(r.stop_id as number)! - rowAbs(r)!)
    shift = Math.round(diffs.reduce((a, b) => a + b, 0) / diffs.length / 86400)
  } else {
    const mergeFirstAbs = mergeRows.map(rowAbs).find((a) => a != null)
    if (mergeFirstAbs != null && keepMaxAbs != null) shift = Math.max(0, Math.ceil((keepMaxAbs - mergeFirstAbs) / 86400))
  }

  // merge 行を keep へ移動（重複駅は破棄、day に shift 適用）
  let moved = 0
  let dropped = 0
  for (const r of mergeRows) {
    if (keepStops.has(r.stop_id)) { dropped++; continue }
    await tx.execute(sql`
      UPDATE trip_timetable SET trip_id = ${keepId},
        arrival_day   = CASE WHEN arrival_time   IS NULL THEN arrival_day   ELSE arrival_day   + ${shift} END,
        departure_day = CASE WHEN departure_time IS NULL THEN departure_day ELSE departure_day + ${shift} END
      WHERE id = ${r.id}`)
    keepStops.add(r.stop_id)
    moved++
  }
  await tx.execute(sql`DELETE FROM trip_timetable WHERE trip_id = ${mergeId}`) // 残った重複行
  await tx.execute(sql`DELETE FROM trips WHERE trip_id = ${mergeId}`)

  // day を再基準化（最早 stop を day0 に）
  const all = await loadRows(tx, keepId)
  let minDay = Infinity
  for (const r of all) {
    if (r.arrival_time != null) minDay = Math.min(minDay, r.arrival_day)
    if (r.departure_time != null) minDay = Math.min(minDay, r.departure_day)
  }
  if (Number.isFinite(minDay) && minDay !== 0) {
    await tx.execute(sql`UPDATE trip_timetable SET arrival_day = arrival_day - ${minDay}, departure_day = departure_day - ${minDay} WHERE trip_id = ${keepId}`)
  }

  // 絶対時刻順に stop_sequence 振り直し
  const sorted = (await loadRows(tx, keepId)).map((r) => ({ id: r.id, abs: rowAbs(r) ?? 0 })).sort((a, b) => a.abs - b.abs)
  for (let i = 0; i < sorted.length; i++) await tx.execute(sql`UPDATE trip_timetable SET stop_sequence = ${i + 1} WHERE id = ${sorted[i].id}`)

  // 代表線区を最多線区で再設定
  const [repRows] = (await tx.execute(sql`
    SELECT ls.line_id AS line_id, COUNT(*) AS c FROM trip_timetable tt
      JOIN line_stops ls ON ls.line_stop_id = tt.line_stop_id
     WHERE tt.trip_id = ${keepId} GROUP BY ls.line_id ORDER BY c DESC LIMIT 1`)) as unknown as [{ line_id: number }[], unknown]
  const repLineId = repRows[0]?.line_id ?? null
  if (repLineId != null) await tx.execute(sql`UPDATE trips SET line_id = ${repLineId} WHERE trip_id = ${keepId}`)

  return { keepId, mergeId, moved, dropped, total: sorted.length, shift, repLineId }
}
