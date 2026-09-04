// apps/api/scripts/calendar/fetch.ts — 内閣府の祝日CSVを取り直す
//
//   pnpm --filter @sendai/api calendar:fetch
//
// 原本は data/calendar/raw/ にコミット済み。祝日は法改正や年次追加で変わるので、
// 年度が変わったら取り直して差分を確認する。
import fs from 'node:fs'
import path from 'node:path'
import { RAW_DIR, HOLIDAY_CSV } from './sources'

async function main(): Promise<void> {
  fs.mkdirSync(RAW_DIR, { recursive: true })
  const res = await fetch(HOLIDAY_CSV.url, { headers: { 'User-Agent': 'SendaiTransit/1.0' } })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${HOLIDAY_CSV.url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  fs.writeFileSync(path.join(RAW_DIR, HOLIDAY_CSV.file), buf)
  console.log(`  ${HOLIDAY_CSV.file}  ${buf.length} bytes  (${HOLIDAY_CSV.note})`)
  console.log('完了。git diff で差分を確認してからコミットすること')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
