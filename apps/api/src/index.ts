// apps/api/src/index.ts — Hono サーバー エントリポイント
import 'dotenv/config'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { db } from './db/index'
import { sql } from 'drizzle-orm'
import { tripsRouter } from './routes/trips'
import { linesRouter } from './routes/lines'
import { timetableRouter } from './routes/timetable'
import { publicRouter } from './routes/public'
import { writeGuard } from './lib/writeGuard'
import { timetableSnapshotStats } from './services/timetableSnapshot'
import { toErrorInfo } from './lib/errors'

const app = new Hono()

app.use('*', logger())

// 公開レイヤ /api/public/* — 外部から叩かれるため CORS 全開放・読み取り専用
app.use('/api/public/*', cors({ origin: '*', allowMethods: ['GET', 'OPTIONS'] }))

// 内部 API は限定オリジンのみ。公開レイヤにはこの制限を掛けない
app.use('/api/*', async (c, next) => {
  if (c.req.path.startsWith('/api/public/')) return next()
  return cors({
    origin: process.env.ALLOWED_ORIGIN ?? 'http://localhost:3010',
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  })(c, next)
})

// 破壊的 API の二重ガード。INTERNAL_API_USER/PASSWORD 未設定のローカルでは無効
app.use('/api/*', writeGuard())

app.route('/api/public/v1', publicRouter)
app.route('/api/trips', tripsRouter)
app.route('/api/lines', linesRouter)
app.route('/api/timetable', timetableRouter)

// ヘルスチェック (DB 疎通確認付き)
app.get('/health', async (c) => {
  try {
    await db.execute(sql`SELECT 1`)
    return c.json({
      ok: true,
      db: 'connected',
      ts: new Date().toISOString(),
      cache: { timetable: timetableSnapshotStats() },
    })
  } catch (e) {
    const { name, message } = toErrorInfo(e)
    console.error(`[health] ${name}: ${message}`)
    return c.json({ ok: false, db: 'error', error: { name, message } }, 500)
  }
})

// グローバルエラーハンドラ（ルート内で catch されなかった例外）
app.onError((e, c) => {
  const { name, message } = toErrorInfo(e)
  console.error(`[uncaught] ${name}: ${message}`)
  return c.json({ ok: false, error: { name, message } }, 500)
})

app.notFound((c) => c.json({ ok: false, error: { name: 'NotFound', message: 'Not found' } }, 404))

const port = Number(process.env.API_PORT ?? 3011)
console.log(`🚇 Sendai Transit API — http://localhost:${port}`)
console.log(`   DB: ${process.env.DB_USER ?? 'sendai_admin'}@${process.env.DB_HOST ?? '127.0.0.1'}/${process.env.DB_NAME ?? 'sendai_transit'}`)

serve({ fetch: app.fetch, port })

export default app
