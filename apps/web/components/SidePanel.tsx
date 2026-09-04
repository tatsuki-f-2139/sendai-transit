'use client'
import { Fragment, useState } from 'react'
import Box from '@mui/material/Box'
import Tabs from '@mui/material/Tabs'
import Tab from '@mui/material/Tab'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListSubheader from '@mui/material/ListSubheader'
import Chip from '@mui/material/Chip'
import Typography from '@mui/material/Typography'
import Alert from '@mui/material/Alert'
import CircularProgress from '@mui/material/CircularProgress'
import TextField from '@mui/material/TextField'
import Button from '@mui/material/Button'
import Divider from '@mui/material/Divider'
import Drawer from '@mui/material/Drawer'
import IconButton from '@mui/material/IconButton'
import ButtonBase from '@mui/material/ButtonBase'
import CloseIcon from '@mui/icons-material/Close'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft'
import { useTripPositions } from '@/hooks/useTripPositions'
import { TimetableLookup } from '@/components/TimetableLookup'
import type { TripPosition } from '@sendai/types'

const UNKNOWN_LINE = '線区不明'

/**
 * 在線一覧を走行中の線区でグループ化する。
 * 線区の並びは路線名（線区不明は末尾）、群内は便番号順。
 * 10秒ポーリングで並びが跳ねないよう、便数のような変動値では並べない。
 */
function groupByLine(positions: TripPosition[]): { lineName: string; trips: TripPosition[] }[] {
  const groups = new Map<string, TripPosition[]>()
  for (const p of positions) {
    // lineName は「現在区間の線区」（複数線区マタギは今走っている線区）
    const name = p.lineName ?? UNKNOWN_LINE
    const g = groups.get(name)
    if (g) g.push(p)
    else groups.set(name, [p])
  }
  return Array.from(groups, ([lineName, trips]) => ({
    lineName,
    trips: trips.sort((a, b) => a.tripNo.localeCompare(b.tripNo, 'ja', { numeric: true })),
  })).sort((a, b) => {
    if (a.lineName === UNKNOWN_LINE) return 1
    if (b.lineName === UNKNOWN_LINE) return -1
    return a.lineName.localeCompare(b.lineName, 'ja')
  })
}

const STATUS_COLOR: Record<string, 'success' | 'warning' | 'default' | 'info' | 'error'> = {
  running:    'success',
  approaching:'warning',
  departed:   'default',
  arrived:    'info',
  realtime:   'info',
  no_data:    'error',
  unknown:    'default',
}

// 画面幅の判定は useMediaQuery ではなく sx のブレークポイントで行う。
// page.tsx がサーバーコンポーネントのため、JS 判定だと初回描画が必ず
// デスクトップ扱いになりハイドレーション不一致とちらつきが出る。
export function SidePanel() {
  const [open, setOpen] = useState(false)
  const { positions, loading, error } = useTripPositions()
  const active = positions.filter((p) => p.lat != null)

  return (
    <>
      {/* デスクトップ: 従来通り右側に常設 */}
      <Box
        sx={{
          width: 280,
          display: { xs: 'none', md: 'flex' },
          flexDirection: 'column',
          bgcolor: 'background.paper',
          borderLeft: '1px solid',
          borderColor: 'divider',
          flexShrink: 0,
        }}
      >
        <PanelBody positions={positions} activeCount={active.length} loading={loading} error={error} wide={false} />
      </Box>

      {/* モバイル: 右端のハンドル（通常時はこれだけ） */}
      <ButtonBase
        onClick={() => setOpen(true)}
        aria-label="走行中便一覧を開く"
        sx={{
          display: { xs: 'flex', md: 'none' },
          position: 'fixed',
          right: 0,
          top: '50%',
          transform: 'translateY(-50%)',
          zIndex: 1100,
          flexDirection: 'column',
          alignItems: 'center',
          gap: 0.5,
          width: 28,
          py: 1.5,
          bgcolor: 'background.paper',
          border: '1px solid',
          borderColor: 'divider',
          borderRight: 'none',
          borderRadius: '6px 0 0 6px',
          boxShadow: '0 2px 8px rgba(0,0,0,.5)',
        }}
      >
        <ChevronLeftIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
        <Typography
          variant="caption"
          sx={{
            writingMode: 'vertical-rl',
            fontFamily: 'monospace',
            fontSize: 11,
            color: 'text.secondary',
            letterSpacing: 1,
          }}
        >
          在線 {active.length}
        </Typography>
      </ButtonBase>

      {/* モバイル: 展開時は全幅オーバーレイ */}
      <Drawer
        anchor="right"
        open={open}
        onClose={() => setOpen(false)}
        sx={{ display: { xs: 'block', md: 'none' } }}
        PaperProps={{ sx: { width: '100%', bgcolor: 'background.paper' } }}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 1.5,
            py: 1,
            borderBottom: '1px solid',
            borderColor: 'divider',
          }}
        >
          <Typography variant="subtitle2" fontFamily="monospace" color="primary.main">
            走行中便
          </Typography>
          <IconButton
            onClick={() => setOpen(false)}
            size="small"
            aria-label="閉じる"
            sx={{ ml: 'auto', color: 'text.secondary' }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Box>
        <PanelBody positions={positions} activeCount={active.length} loading={loading} error={error} wide />
      </Drawer>
    </>
  )
}

// タブ + 一覧の本体。デスクトップの常設パネルとモバイルの Drawer で共用する。
function PanelBody({
  positions,
  activeCount,
  loading,
  error,
  wide,
}: {
  positions: TripPosition[]
  activeCount: number
  loading: boolean
  error: string | null
  /** 全幅（モバイル Drawer）か。時刻照会の日跨ぎ表記（翌/翌々 or ㋵）の切替に使う */
  wide: boolean
}) {
  const [tab, setTab] = useState(0)

  return (
    <>
      <Tabs
        value={tab}
        onChange={(_, v) => setTab(v)}
        variant="fullWidth"
        sx={{ borderBottom: '1px solid', borderColor: 'divider', minHeight: 36 }}
      >
        <Tab label={`在線 (${activeCount})`} sx={{ minHeight: 36, fontSize: 12 }} />
        <Tab label="時刻照会" sx={{ minHeight: 36, fontSize: 12 }} />
      </Tabs>

      <Box sx={{ flex: 1, overflowY: 'auto', p: 0.5 }}>
        {error && (
          <Alert severity="error" sx={{ m: 1, fontSize: 11 }}>
            {error}
          </Alert>
        )}

        {tab === 0 && (
          loading ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}>
              <CircularProgress size={24} />
            </Box>
          ) : (
            <List dense disablePadding>
              {groupByLine(positions).map((g) => (
                <Fragment key={g.lineName}>
                  <ListSubheader
                    sx={{
                      lineHeight: '24px',
                      px: 1,
                      fontFamily: 'monospace',
                      fontSize: 11,
                      color: 'primary.main',
                      bgcolor: 'background.paper',
                      borderBottom: '1px solid',
                      borderColor: 'divider',
                    }}
                  >
                    {g.lineName} ({g.trips.length})
                  </ListSubheader>
                  {g.trips.map((p) => (
                    <TripListItem key={`${p.tripId}-${p.serviceDayOffset ?? 0}`} trip={p} />
                  ))}
                </Fragment>
              ))}
            </List>
          )
        )}

        {tab === 1 && <TimetableLookup wide={wide} />}
      </Box>
    </>
  )
}

function TripListItem({ trip }: { trip: TripPosition }) {
  return (
    <ListItem
      divider
      dense
      sx={{ py: 0.5, alignItems: 'flex-start', flexDirection: 'column' }}
    >
      <Box sx={{ display: 'flex', width: '100%', alignItems: 'center', gap: 1 }}>
        <Typography variant="body2" fontWeight={700} fontFamily="monospace" color="primary.main">
          {trip.tripNo}
        </Typography>
        <Chip
          label={trip.status}
          size="small"
          color={STATUS_COLOR[trip.status] ?? 'default'}
          sx={{ height: 16, fontSize: 10, ml: 'auto' }}
        />
      </Box>
      {/* 線区は groupByLine のヘッダが持つため行では出さない */}
      {trip.lastDepartedStop && (
        <Typography variant="caption" color="text.primary">
          {trip.lastDepartedStop} → {trip.nextArrivalStop ?? '終点'}
        </Typography>
      )}
    </ListItem>
  )
}
