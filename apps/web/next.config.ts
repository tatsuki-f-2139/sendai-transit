import type { NextConfig } from 'next'

// 本番はリバースプロキシ配下のサブパスにぶら下げる場合に basePath を付ける。
// ローカルは root で動かすため未設定にする。環境変数で切り替える:
//   本番 .env.local: NEXT_PUBLIC_BASE_PATH=/sendai
//   ローカル:        未設定（root）
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? ''

// 静的配信版のビルド。API も DB も要らないので out/ を丸ごと静的ホスティングに置ける
const staticExport = process.env.NEXT_PUBLIC_STATIC === '1'

const nextConfig: NextConfig = {
  ...(basePath ? { basePath } : {}),
  ...(staticExport ? { output: 'export' as const, images: { unoptimized: true } } : {}),
  // API プロキシ（Next.js → Hono）。ローカルはこの rewrite で :3011 に流す。
  // ポートは stella_v2（3000/3001）と衝突しないよう 3010/3011 を使う。
  // 静的書き出しでは rewrite が使えない（そもそも API を使わないので不要）。
  // キーごと外さないと next build が警告を出す
  ...(staticExport ? {} : {
    async rewrites() {
      return [
        {
          source: `${basePath}/api/:path*`,
          destination: `${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3011'}/api/:path*`,
          basePath: false,
        },
      ]
    },
  }),
}

export default nextConfig
