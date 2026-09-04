// theme/index.ts — MUI テーマ定義（紫と白を基調とした明るい配色）
//
// メインカラーは東北大学のスクールカラー「紫」。
// 大学の VI ガイドラインで公開されている指定値（CMYK/RGB）は取得できていないため、
// 下の TOHOKU_PURPLE は見た目で寄せた値。正式な指定色が分かったらここだけ差し替える。
import { createTheme } from '@mui/material/styles'

/** 東北大学のスクールカラー「紫」（基準色）。AppBar など面で使う */
export const TOHOKU_PURPLE = '#5B2A86'
/** 白地の上で使う紫（本文・アイコン） */
const PURPLE_MAIN = '#6B3299'
const PURPLE_LIGHT = '#F3EDF9'

const BG_DEFAULT = '#FFFFFF'
const BG_PAPER = '#FFFFFF'
const DIVIDER = '#E3D9EE'

export const theme = createTheme({
  palette: {
    mode: 'light',
    primary:   { main: PURPLE_MAIN, light: PURPLE_LIGHT, dark: TOHOKU_PURPLE, contrastText: '#ffffff' },
    secondary: { main: '#2E7D32' },
    error:     { main: '#C62828' },
    warning:   { main: '#ED6C02' },
    background: {
      default: BG_DEFAULT,
      paper:   BG_PAPER,
    },
    text: {
      primary:   '#1F1430',
      secondary: '#6B6280',
    },
    divider: DIVIDER,
  },
  typography: {
    fontFamily: '"Noto Sans JP", "Inter", sans-serif',
    fontSize: 13,
  },
  shape: { borderRadius: 8 },
  components: {
    MuiAppBar: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
          backgroundColor: TOHOKU_PURPLE,
          color: '#ffffff',
        },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        paper: { backgroundColor: BG_PAPER, borderRight: `1px solid ${DIVIDER}` },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: DIVIDER },
        head: { backgroundColor: PURPLE_LIGHT, fontWeight: 600 },
      },
    },
  },
})
