// apps/api/scripts/subway/fetch.ts — 出典から原本を取り直す
//
//   pnpm --filter @sendai/api subway:fetch
//
// 原本は data/subway/raw/ にコミット済みなので、通常は実行不要。
// 改正で出典が更新されたときだけ走らせ、差分を確認してからコミットする。
import fs from 'node:fs'
import path from 'node:path'
import { RAW_DIR, GEO_SOURCES, TIMETABLE_SOURCES } from './sources'

async function download(url: string, dest: string, note: string): Promise<void> {
  const res = await fetch(url, { headers: { 'User-Agent': 'SendaiTransit/1.0' } })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  fs.writeFileSync(dest, buf)
  console.log(`  ${path.basename(dest)}  ${buf.length} bytes  (${note})`)
}

async function main(): Promise<void> {
  fs.mkdirSync(RAW_DIR, { recursive: true })
  console.log(`取得先: ${RAW_DIR}`)
  for (const s of GEO_SOURCES) {
    await download(s.url, path.join(RAW_DIR, s.file), s.note)
  }
  for (const s of TIMETABLE_SOURCES) {
    await download(s.url, path.join(RAW_DIR, s.file), `${s.lineCode} ${s.dayType} ${s.dir}`)
  }
  console.log('完了。git diff で差分を確認してからコミットすること')
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
