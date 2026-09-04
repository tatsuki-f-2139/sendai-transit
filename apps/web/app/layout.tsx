import type { Metadata } from 'next'
import { MuiProvider } from '@/components/providers/MuiProvider'
import './globals.css'

export const metadata: Metadata = {
  title: 'TOHOKU UNIV. TRANSIT',
  description: '仙台市地下鉄・東北大学キャンパスバス 走行位置',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <MuiProvider>{children}</MuiProvider>
      </body>
    </html>
  )
}
