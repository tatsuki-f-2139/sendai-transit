import type { NextConfig } from 'next'

// 本番はリバースプロキシ配下のサブパスにぶら下げる場合に basePath を付ける。
// ローカルは root で動かすため未設定にする。環境変数で切り替える:
//   本番 .env.local: NEXT_PUBLIC_BASE_PATH=/sendai
//   ローカル:        未設定（root）
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? ''

const nextConfig: NextConfig = {
  ...(basePath ? { basePath } : {}),
  // API プロキシ（Next.js → Hono）。ローカルはこの rewrite で :3011 に流す。
  // ポートは stella_v2（3000/3001）と衝突しないよう 3010/3011 を使う。
  async rewrites() {
    return [
      {
        source: `${basePath}/api/:path*`,
        destination: `${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3011'}/api/:path*`,
        basePath: false,
      },
    ]
  },
}

export default nextConfig
