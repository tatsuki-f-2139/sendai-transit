'use client'
import AppBar from '@mui/material/AppBar'
import Toolbar from '@mui/material/Toolbar'
import Typography from '@mui/material/Typography'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Box from '@mui/material/Box'
import { useEffect, useState } from 'react'
import VehicleIcon from '@mui/icons-material/DirectionsBus'

// editor はリバースプロキシの basic 認証配下（/editor/* は 401 + WWW-Authenticate を返す）。
// next/link だと以下2点のリスクがあるため、素の <a> によるフルナビゲーションにする。
//  1. 自動プリフェッチが認証必須ルートへ飛びうる。prefetch={false} でもホバー時は残る
//     （Next 15 の型定義に明記: "will still happen on hover"）ので false では塞げない。
//  2. クライアント側 RSC 遷移は 401 をネイティブ認証ダイアログに繋げられず、
//     黙って失敗する（同種の事象を editor の保存で経験済み）。
// フルナビゲーションならブラウザが basic_auth のハンドシェイクを正しく処理する。
// ※ <a> は basePath が自動付与されないので明示的に前置する。
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? ''

// 静的配信版（NEXT_PUBLIC_STATIC=1）は API が無いので editor を出さない。
// 地図と時刻照会はバンドルだけで動くが、editor は書き込み API が要る
const STATIC_BUILD = process.env.NEXT_PUBLIC_STATIC === '1'

export function Topbar() {
  const [time, setTime] = useState('--:--:--')

  useEffect(() => {
    const tick = () =>
      setTime(new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' }))
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [])

  return (
    <AppBar position="static" elevation={0}>
      <Toolbar variant="dense" sx={{ gap: 1 }}>
        <VehicleIcon sx={{ color: 'primary.contrastText', mr: 0.5 }} />
        <Typography
          variant="subtitle1"
          fontWeight={700}
          letterSpacing={1.5}
          color="primary.contrastText"
          sx={{ flexGrow: 0, mr: 2, fontFamily: 'monospace' }}
        >
          TOHOKU UNIV. TRANSIT
        </Typography>

        {/* editor はスマートフォンから使わない方針のため md 未満では出さない
            （ルート自体は有効。保護はリバースプロキシの basic 認証側で行う） */}
        <Box sx={{ flexGrow: 1, display: STATIC_BUILD ? 'none' : { xs: 'none', md: 'flex' }, gap: 1 }}>
          {[
            { href: '/editor/lines',    label: '路線・停留所' },
            { href: '/editor/geometry', label: '線形' },
          ].map(({ href, label }) => (
            <Button
              key={href}
              component="a"
              href={`${BASE_PATH}${href}`}
              size="small"
              sx={{ color: 'rgba(255,255,255,0.72)', '&:hover': { color: '#fff' } }}
            >
              {label}
            </Button>
          ))}
        </Box>

        {/* モバイルではリンク群が消えるため、時計を右端に寄せるスペーサを補う */}
        <Box sx={{ flexGrow: 1, display: { xs: 'block', md: 'none' } }} />

        <Chip
          label={time}
          size="small"
          sx={{ fontFamily: 'monospace', color: 'rgba(255,255,255,0.85)', borderColor: 'rgba(255,255,255,0.35)' }}
          variant="outlined"
        />
      </Toolbar>
    </AppBar>
  )
}
