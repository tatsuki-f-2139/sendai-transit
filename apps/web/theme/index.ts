// theme/index.ts — MUI ダークテーマ定義
//
// メインカラーは東北大学のスクールカラー「紫」。
// 大学の VI ガイドラインで公開されている指定値（CMYK/RGB）は取得できていないため、
// 下の TOHOKU_PURPLE は見た目で寄せた値。正式な指定色が分かったらここだけ差し替える。
import { createTheme } from '@mui/material/styles'

/** 東北大学のスクールカラー「紫」（基準色）。AppBar など面で使う */
export const TOHOKU_PURPLE = '#5B2A86'
/** 暗い背景の上で文字・アイコンとして読める明度に上げた紫 */
const PURPLE_MAIN = '#9A63D1'
const PURPLE_LIGHT = '#C4A2E8'

// 背景は紫に寄せたニュートラル。青系スレートのままだと主色が浮く
const BG_DEFAULT = '#151020'
const BG_PAPER = '#211A30'
const DIVIDER = '#3B3050'

export const theme = createTheme({
  palette: {
    mode: 'dark',
    primary:   { main: PURPLE_MAIN, light: PURPLE_LIGHT, dark: TOHOKU_PURPLE, contrastText: '#ffffff' },
    secondary: { main: '#22c55e' }, // green-500
    error:     { main: '#ef4444' },
    warning:   { main: '#f59e0b' },
    background: {
      default: BG_DEFAULT,
      paper:   BG_PAPER,
    },
    text: {
      primary:   '#f2eefa',
      secondary: '#a99fc0',
    },
    divider: DIVIDER,
  },
  typography: {
    fontFamily: '"Noto Sans JP", "Inter", sans-serif',
    fontSize: 13,
  },
  shape: { borderRadius: 6 },
  components: {
    MuiAppBar: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
          backgroundColor: TOHOKU_PURPLE,
          borderBottom: `1px solid ${DIVIDER}`,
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
        head: { backgroundColor: BG_DEFAULT, fontWeight: 600 },
      },
    },
  },
})
