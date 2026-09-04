// apps/api/scripts/calendar/build.ts — 祝日CSV＋大学の運行日ルール → data/calendar/build/calendar.json
//
//   pnpm --filter @sendai/api calendar:build
//
// 地下鉄は祝日が休日ダイヤになり、キャンパスバスは祝日が運休（ただし全学授業日の祝日は運行）。
// 曜日だけでは決められないので、内閣府の祝日データを取り込んで持たせる。
import fs from 'node:fs'
import path from 'node:path'
import { campusRuns, subwayDayType, createCalendar } from '@sendai/core'
import { RAW_DIR, BUILD_DIR, HOLIDAY_CSV, CAMPUS_RULES_FILE, YEARS_BACK, YEARS_AHEAD } from './sources'

interface CampusRules {
  closedRanges: [string, string][]
  openOnHolidays: string[]
}

/** 内閣府の CSV は Shift_JIS、日付は "YYYY/M/D" */
function readHolidays(): { date: string; name: string }[] {
  const buf = fs.readFileSync(path.join(RAW_DIR, HOLIDAY_CSV.file))
  const text = new TextDecoder('shift_jis').decode(buf)
  return text.trim().split(/\r?\n/).slice(1).map((line) => {
    const [raw, name] = line.split(',')
    const [y, m, d] = raw.trim().split('/')
    return { date: `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, name: (name ?? '').trim() }
  })
}

function main(): void {
  fs.mkdirSync(BUILD_DIR, { recursive: true })

  const rules: CampusRules = JSON.parse(
    fs.readFileSync(path.join(RAW_DIR, CAMPUS_RULES_FILE), 'utf-8'),
  )

  // 配信サイズを抑えるため、使う年ぶんだけ残す
  const thisYear = new Date().getFullYear()
  const from = thisYear - YEARS_BACK
  const to = thisYear + YEARS_AHEAD
  const all = readHolidays()
  const holidays = all.filter((h) => {
    const y = Number(h.date.slice(0, 4))
    return y >= from && y <= to
  })

  // 内閣府の CSV は数年先までしか無い。窓が足りていなければ知らせる
  const maxYear = Math.max(...all.map((h) => Number(h.date.slice(0, 4))))
  const warnings: string[] = []
  if (to > maxYear) {
    warnings.push(
      `${maxYear + 1}年以降の祝日データが出典にありません（CSV の最終年は ${maxYear}）。` +
      `その年に入る前に calendar:fetch で取り直すこと`,
    )
  }

  const calendar = {
    generatedAt: new Date().toISOString(),
    source: HOLIDAY_CSV.url,
    years: [from, to] as [number, number],
    holidays: holidays.map((h) => h.date),
    campus: rules,
  }
  const out = path.join(BUILD_DIR, 'calendar.json')
  fs.writeFileSync(out, JSON.stringify(calendar, null, 1))

  // --- 検算 ---
  const cal = createCalendar(calendar)
  console.log(`祝日     ${holidays.length}件（${from}〜${to}年、出典 ${all.length}件から抽出）`)
  console.log(`運休期間 ${rules.closedRanges.map(([a, b]) => `${a}〜${b}`).join(' / ')}`)
  console.log(`特例運行 ${rules.openOnHolidays.join(' / ')}`)
  console.log(`出力     ${out}`)
  for (const w of warnings) console.log(`⚠ ${w}`)

  // 特例日が実際に祝日になっているか。祝日でなければ指定が効いていない（スポーツの日は毎年動く）
  console.log()
  console.log('特例運行日の検算:')
  for (const md of rules.openOnHolidays) {
    for (let y = from; y <= to; y++) {
      const ymd = `${y}-${md}`
      const h = holidays.find((x) => x.date === ymd)
      const runs = campusRuns(ymd, cal)
      console.log(`  ${ymd}  ${h ? `祝日(${h.name})` : '祝日ではない'}  → バス${runs ? '運行' : '運休'}`)
    }
  }

  // 平日にあたる祝日で、バスが運休・地下鉄が休日ダイヤになるか
  const weekdayHolidays = holidays
    .filter((h) => Number(h.date.slice(0, 4)) === thisYear)
    .filter((h) => {
      const dow = new Date(`${h.date}T00:00:00Z`).getUTCDay()
      return dow !== 0 && dow !== 6
    })
  console.log()
  console.log(`${thisYear}年の平日にあたる祝日 ${weekdayHolidays.length}件:`)
  for (const h of weekdayHolidays) {
    console.log(
      `  ${h.date} ${h.name.padEnd(8)} 地下鉄=${subwayDayType(h.date, cal)}  バス=${campusRuns(h.date, cal) ? '運行' : '運休'}`,
    )
  }
}

main()
