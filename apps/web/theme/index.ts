// theme/index.ts — MUI ダークテーマ定義
import { createTheme } from '@mui/material/styles'

export const theme = createTheme({
  palette: {
    mode: 'dark',
    primary:   { main: '#3b82f6' }, // blue-500
    secondary: { main: '#22c55e' }, // green-500
    error:     { main: '#ef4444' },
    warning:   { main: '#f59e0b' },
    background: {
      default: '#0f172a', // slate-900
      paper:   '#1e293b', // slate-800
    },
    text: {
      primary:   '#f1f5f9', // slate-100
      secondary: '#94a3b8', // slate-400
    },
    divider: '#334155',     // slate-700
  },
  typography: {
    fontFamily: '"Noto Sans JP", "Inter", sans-serif',
    fontSize: 13,
  },
  shape: { borderRadius: 6 },
  components: {
    MuiAppBar: {
      styleOverrides: {
        root: { backgroundImage: 'none', backgroundColor: '#0f172a', borderBottom: '1px solid #334155' },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        paper: { backgroundColor: '#1e293b', borderRight: '1px solid #334155' },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: { borderColor: '#334155' },
        head: { backgroundColor: '#0f172a', fontWeight: 600 },
      },
    },
  },
})
