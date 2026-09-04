// apps/api/src/lib/errors.ts — エラーハンドリング共通ユーティリティ

import type { Context } from 'hono'

/** catch ブロックで受け取った unknown から name・message・causes を抽出する */
export function toErrorInfo(e: unknown): {
  name: string
  message: string
  causes?: string[]   // AggregateError など複数エラーを持つ場合のみ付与
} {
  if (e instanceof AggregateError) {
    // 複数エラーを errors[] から展開してフラットに返す
    const causes = e.errors.map((inner: unknown) =>
      inner instanceof Error ? `${inner.name}: ${inner.message}` : String(inner),
    )
    return { name: 'AggregateError', message: e.message, causes }
  }
  if (e instanceof Error) {
    return { name: e.name, message: e.message }
  }
  return { name: 'UnknownError', message: String(e) }
}

/**
 * 500 エラーレスポンスを返す共通ヘルパー
 * 必ず name と message を含む JSON を返す
 *
 * @example
 * } catch (e) {
 *   return serverError(c, e, '[trips/positions]')
 * }
 */
export function serverError(c: Context, e: unknown, label = ''): Response {
  const info = toErrorInfo(e)
  const logMsg = info.causes
    ? `${info.name}: ${info.message} | causes: ${info.causes.join(' / ')}`
    : `${info.name}: ${info.message}`
  console.error(`${label} ${logMsg}`)
  return c.json({ ok: false, error: info }, 500)
}

/** 400 Bad Request（error は {name, message} の統一形式） */
export function badRequest(c: Context, message: string): Response {
  return c.json({ ok: false, error: { name: 'ValidationError', message } }, 400)
}

/** 404 Not Found（error は {name, message} の統一形式） */
export function notFound(c: Context, message = '対象が見つかりません'): Response {
  return c.json({ ok: false, error: { name: 'NotFound', message } }, 404)
}
