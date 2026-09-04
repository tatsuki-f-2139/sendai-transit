// apps/api/scripts/campusbus/fetch.ts — 運行区間 KML を出典（Google My Maps）から取り直す
//
//   pnpm --filter @sendai/api campusbus:fetch
//
// 原本は data/campusbus/raw/ にコミット済みなので通常は実行不要。
// 経路が変わったときだけ走らせ、差分を確認してからコミットする。
// ※時刻表(timetables.json)は PDF からの手起こしなので、ここでは取得できない。
import fs from 'node:fs'
import path from 'node:path'
import { RAW_DIR, KML_SOURCES } from './sources'

async function main(): Promise<void> {
  fs.mkdirSync(RAW_DIR, { recursive: true })
  console.log(`取得先: ${RAW_DIR}`)
  for (const s of KML_SOURCES) {
    const res = await fetch(s.url, { headers: { 'User-Agent': 'SendaiTransit/1.0' } })
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${s.url}`)
    const buf = Buffer.from(await res.arrayBuffer())
    fs.writeFileSync(path.join(RAW_DIR, s.file), buf)
    console.log(`  ${s.file}  ${buf.length} bytes  (${s.note})`)
  }
  console.log('完了。git diff で差分を確認してからコミットすること')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
