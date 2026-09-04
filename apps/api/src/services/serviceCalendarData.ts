// apps/api/src/services/serviceCalendarData.ts — 運行日カレンダーの読み込み（サーバ側）
//
// 静的配信版はバンドルに同梱したカレンダーを使う。サーバ版（この API）は同じ JSON を
// ファイルから読む。読めない場合は曜日だけの判定に落ちる（祝日が効かなくなる）ので、
// 起動ログで分かるようにしておく。
import fs from 'node:fs'
import path from 'node:path'
import { createCalendar, EMPTY_CALENDAR, type ServiceCalendar } from '@sendai/core'

/** apps/api/src/services から見たリポジトリルート */
const CALENDAR_JSON = path.resolve(__dirname, '../../../..', 'data', 'calendar', 'build', 'calendar.json')

let cached: ServiceCalendar | null = null

/** 運行日カレンダーを返す（1回だけ読む） */
export function getServiceCalendar(): ServiceCalendar {
  if (cached) return cached
  try {
    const raw = JSON.parse(fs.readFileSync(CALENDAR_JSON, 'utf-8'))
    cached = createCalendar(raw)
    console.log(`[calendar] 祝日 ${raw.holidays?.length ?? 0}件を読み込みました`)
  } catch {
    cached = EMPTY_CALENDAR
    console.warn(
      `[calendar] ${CALENDAR_JSON} を読めませんでした。曜日だけで判定します` +
      '（祝日・大学の運休期間が反映されません）。calendar:build を実行してください',
    )
  }
  return cached
}
