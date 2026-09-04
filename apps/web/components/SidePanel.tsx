'use client'
import { useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import Drawer from '@mui/material/Drawer'
import IconButton from '@mui/material/IconButton'
import ButtonBase from '@mui/material/ButtonBase'
import useMediaQuery from '@mui/material/useMediaQuery'
import { useTheme } from '@mui/material/styles'
import CloseIcon from '@mui/icons-material/Close'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft'
import { TripTimetable } from '@/components/TripTimetable'
import { StopTimetable } from '@/components/StopTimetable'
import { useSelection } from '@/hooks/useSelection'

const PANEL_WIDTH = 320

/**
 * 右パネルの中身。地図で選んだものをそのまま出す（検索も照会ボタンも持たない）。
 * 停留所を選べばその停留所の時刻表、便を選べばその便の時刻表。
 */
function PanelBody() {
  const { selectedStopCode, selectedTrip } = useSelection()
  if (selectedStopCode) return <StopTimetable />
  if (selectedTrip) return <TripTimetable />
  return (
    <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
      地図の停留所か車両を選んでください
    </Typography>
  )
}

/**
 * 時刻表パネル。
 * PC は右に固定表示、スマホは端のつまみから Drawer で開く。
 * 地図で停留所を選んだときは閉じていても開く（選択の結果がすぐ見えるように）。
 */
export function SidePanel() {
  const theme = useTheme()
  const isMobile = useMediaQuery(theme.breakpoints.down('md'))
  const [open, setOpen] = useState(true)
  const { selectedStopCode } = useSelection()

  useEffect(() => {
    if (selectedStopCode) setOpen(true)
  }, [selectedStopCode])

  const handle = (
    <ButtonBase
      onClick={() => setOpen(true)}
      aria-label="時刻表を開く"
      sx={{
        position: isMobile ? 'absolute' : 'static',
        right: 0, bottom: 96, zIndex: 1200,
        alignSelf: 'flex-start', mt: isMobile ? 0 : 1,
        bgcolor: 'primary.dark', color: '#fff',
        borderRadius: '8px 0 0 8px', px: 0.75, py: 1.5,
        writingMode: 'vertical-rl', fontSize: 13, fontWeight: 700, letterSpacing: 2,
        boxShadow: 3,
      }}
    >
      時刻表
    </ButtonBase>
  )

  if (isMobile) {
    return (
      <>
        {handle}
        <Drawer
          anchor="bottom"
          open={open}
          onClose={() => setOpen(false)}
          slotProps={{ paper: { sx: { height: '75dvh', borderRadius: '12px 12px 0 0' } } }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', px: 1.5, py: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
            <Typography variant="subtitle2" fontWeight={700} sx={{ flex: 1 }}>時刻表</Typography>
            <IconButton size="small" aria-label="閉じる" onClick={() => setOpen(false)}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Box>
          <Box sx={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
            <PanelBody />
          </Box>
        </Drawer>
      </>
    )
  }

  if (!open) return handle

  return (
    <Box
      component="aside"
      sx={{
        width: PANEL_WIDTH, flexShrink: 0,
        borderLeft: '1px solid', borderColor: 'divider',
        bgcolor: 'background.paper',
        display: 'flex', flexDirection: 'column', minHeight: 0,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', px: 1.5, py: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
        <Typography variant="subtitle2" fontWeight={700} sx={{ flex: 1 }}>時刻表</Typography>
        <IconButton size="small" aria-label="パネルを閉じる" onClick={() => setOpen(false)}>
          <ChevronLeftIcon fontSize="small" sx={{ transform: 'rotate(180deg)' }} />
        </IconButton>
      </Box>
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        <PanelBody />
      </Box>
    </Box>
  )
}
