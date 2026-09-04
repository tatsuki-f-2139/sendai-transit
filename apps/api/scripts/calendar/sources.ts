// apps/api/scripts/calendar/sources.ts — 運行日カレンダーの出典
//
// **出典の唯一の定義。**追加・変更したら docs/DATA_SOURCES.md も同時に更新すること。
import path from 'node:path'

export const REPO_ROOT = path.resolve(__dirname, '../../../..')
export const RAW_DIR = path.join(REPO_ROOT, 'data', 'calendar', 'raw')
export const BUILD_DIR = path.join(REPO_ROOT, 'data', 'calendar', 'build')

/** 国民の祝日（内閣府）。Shift_JIS の CSV */
export const HOLIDAY_CSV = {
  file: 'syukujitsu.csv',
  url: 'https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv',
  page: 'https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html',
  note: '国民の祝日について（内閣府）',
} as const

/** 大学の運行日ルール（手入力。学年暦が変わったら直す） */
export const CAMPUS_RULES_FILE = 'campus_calendar.json'

/**
 * バンドルに載せる祝日の範囲。今年の前年から3年ぶんあれば足りる
 * （過去日は表示に使わないが、日跨ぎ便の始発日判定で前日を見るため前年から入れる）
 */
export const YEARS_BACK = 1
export const YEARS_AHEAD = 2
