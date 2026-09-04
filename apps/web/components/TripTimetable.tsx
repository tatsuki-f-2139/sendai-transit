'use client'
import { useEffect, useMemo, useRef } from 'react'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import Chip from '@mui/material/Chip'
import Button from '@mui/material/Button'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TableCell from '@mui/material/TableCell'
import { useBundle } from '@/hooks/useBundle'
import { useSelection } from '@/hooks/useSelection'
import { tripTimetable } from '@/lib/bundle'
import { nowSeconds } from '@sendai/core'

/**
 * 地図で選んだ便の時刻表。
 * 便名を打って照会する操作は持たない（地図で選んだものをそのまま出す）。
 * 始発日は当日固定なので日付の指定も無い。
 */
export function TripTimetable() {
  const { bundle } = useBundle()
  const { selectedTrip, selectTrip } = useSelection()

  const tt = useMemo(
    () => (bundle && selectedTrip ? tripTimetable(bundle, selectedTrip.tripId) : null),
    [bundle, selectedTrip],
  )

  // 走行インスタンスの始発日ぶんだけ現在時刻をずらして「通過済み」を判定する
  const nowMin = Math.floor(nowSeconds() / 60) + (selectedTrip?.serviceDayOffset ?? 0) * 1440
  const nextIndex = tt ? tt.stops.findIndex((s) => s.absMin >= nowMin) : -1

  const nextRef = useRef<HTMLTableRowElement | null>(null)
  useEffect(() => {
    nextRef.current?.scrollIntoView({ block: 'center' })
  }, [selectedTrip, nextIndex])

  if (!tt) return null

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box sx={{ px: 1.5, py: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="subtitle2" fontWeight={700} sx={{ flex: 1 }}>
            {tt.destination ? `${tt.destination}行` : tt.tripNo}
          </Typography>
          {tt.isExtra && <Chip label="臨時便" size="small" color="warning" sx={{ height: 18, fontSize: 10 }} />}
          <Button size="small" onClick={() => selectTrip(null)}>閉じる</Button>
        </Box>
        <Typography variant="caption" color="text.secondary">
          {tt.serviceName}
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ ml: 1, fontFamily: 'monospace' }}>
          {tt.tripNo}
        </Typography>
      </Box>

      <Box sx={{ overflowY: 'auto', flex: 1 }}>
        <Table size="small" stickyHeader>
          <TableHead>
            <TableRow>
              <TableCell sx={{ width: 64 }}>発</TableCell>
              <TableCell>停留所</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {tt.stops.map((s, i) => {
              const isNext = i === nextIndex
              return (
                <TableRow
                  key={s.stopSequence}
                  ref={isNext ? nextRef : undefined}
                  sx={{
                    bgcolor: isNext ? 'primary.light' : undefined,
                    opacity: s.absMin < nowMin ? 0.45 : 1,
                  }}
                >
                  <TableCell sx={{ fontFamily: 'monospace', fontWeight: isNext ? 700 : 400, whiteSpace: 'nowrap' }}>
                    {s.day > 0 && <Box component="span" sx={{ fontSize: 10, mr: 0.25 }}>翌</Box>}
                    {s.departure}
                  </TableCell>
                  <TableCell sx={{ lineHeight: 1.3 }}>
                    {s.stopName}
                    {s.isTerminal && <Chip label="終点" size="small" sx={{ ml: 0.5, height: 16, fontSize: 9 }} />}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </Box>
    </Box>
  )
}
