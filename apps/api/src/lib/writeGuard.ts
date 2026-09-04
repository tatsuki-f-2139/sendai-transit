// apps/api/src/lib/writeGuard.ts — 破壊的 API（書き込み）の二重ガード
//
// 本番では Caddy が /api/* の書き込みメソッドに basic_auth を掛ける（一次防御）。
// ここは二次防御: :3001 を直に叩かれても、正しい Basic 認証が無い書き込みを拒否する。
// Caddy は認証済みの Authorization ヘッダをそのままバックエンドに渡すので、
// ここでは同じ資格情報を検証するだけでよい。
//
// 資格情報は環境変数から取る（コード・JS には出さない）:
//   INTERNAL_API_USER / INTERNAL_API_PASSWORD
// 両方が未設定なら **ガードは無効**（ローカル開発は認証なしで動く）。
// 設定されていれば、書き込みメソッドに正しい Basic 認証が無ければ 401 を返す。
//
// 対象は GET/HEAD/OPTIONS 以外（POST/PUT/DELETE/PATCH）。読み取りは素通し。
// 公開レイヤ /api/public/* は GET のみなので、ここに来ても素通しになる。
import type { MiddlewareHandler } from 'hono'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// basic 認証を回避して通す書き込みパス（選択専用）。
// 遅延の「候補選択」だけは非破壊・可逆なので、別トークンで守り basic を免除する。
// ⚠️ Caddy 側でも同じパスだけ basic_auth を外すこと（このガードは二次防御）。
// 応答にデータを返さない・source_pref 以外は変更しない設計とセットで安全。
const AUTH_EXEMPT_PATHS = new Set(['/api/trips/delay-select'])

/** "user:pass" を base64 した Basic 認証値。未設定なら null（＝ガード無効） */
function expectedCredential(): string | null {
  const user = process.env.INTERNAL_API_USER
  const pass = process.env.INTERNAL_API_PASSWORD
  if (!user || !pass) return null
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64')
}

/**
 * 書き込みメソッドに Basic 認証を要求するミドルウェア。
 * 資格情報が未設定の環境（ローカル）では常に素通しする。
 */
export function writeGuard(): MiddlewareHandler {
  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) return next()
    // 選択専用パスは basic を免除（route 側でトークン検査する）
    if (AUTH_EXEMPT_PATHS.has(c.req.path)) return next()

    const expected = expectedCredential()
    if (expected == null) return next() // 未設定＝ガード無効（開発）

    const auth = c.req.header('authorization')
    if (auth !== expected) {
      // Caddy 側で既に弾かれているのが通常。ここに来る＝:3001 直叩き等。
      // WWW-Authenticate は付けない（Caddy と二重プロンプトになるのを避ける）
      return c.json(
        { ok: false, error: { name: 'Unauthorized', message: '書き込みには認証が必要です' } },
        401,
      )
    }
    return next()
  }
}
