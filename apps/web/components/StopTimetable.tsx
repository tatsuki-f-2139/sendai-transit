'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import Chip from '@mui/material/Chip'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TableCell from '@mui/material/TableCell'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import { useBundle } from '@/hooks/useBundle'
import { useSelection } from '@/hooks/useSelection'
import { stopTimetable } from '@/lib/bundle'
import { nowSeconds } from '@sendai/core'

/**
 * 選択された停留所（バス停・地下鉄駅）の着発時刻表。
 * 現在時刻の直後の便までスクロールを合わせ、次の1本を強調する。
 */
export function StopTimetable() {
  const { bundle } = useBundle()
  const { selectedStopCode, selectStop } = useSelection()

  const stop = bundle?.stops.find((s) => s.stopCode === selectedStopCode) ?? null
  // 「出発のみ表示」= 当停留所止まり（ここで運行が終わる便）を隠す。
  // ここで終わる便は「乗る」用途では不要なので、まとめて落とせるようにする
  const [hideTerminal, setHideTerminal] = useState(false)
  const all = useMemo(
    () => (bundle && selectedStopCode ? stopTimetable(bundle, selectedStopCode) : []),
    [bundle, selectedStopCode],
  )
  const rows = useMemo(
    () => (hideTerminal ? all.filter((r) => !r.isTerminal) : all),
    [all, hideTerminal],
  )
  const terminalCount = all.length - all.filter((r) => !r.isTerminal).length

  // 「次の便」= 現在時刻以降で最初の行。ここから下だけを既定で見せる
  const nowMin = Math.floor(nowSeconds() / 60)
  const nextIndex = rows.findIndex((r) => r.absMin >= nowMin)

  // 開いた直後に「次の便」が見えるところまでスクロールする（始発から追わせない）
  const nextRef = useRef<HTMLTableRowElement | null>(null)
  useEffect(() => {
    nextRef.current?.scrollIntoView({ block: 'center' })
  }, [selectedStopCode, nextIndex])

  if (!stop) return null

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box sx={{ px: 1.5, py: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="subtitle2" fontWeight={700} sx={{ flex: 1 }}>{stop.stopName}</Typography>
          <Button size="small" onClick={() => selectStop(null)}>閉じる</Button>
        </Box>
        {terminalCount > 0 && (
          <FormControlLabel
            sx={{ m: 0 }}
            control={
              <Checkbox
                size="small"
                checked={hideTerminal}
                onChange={(e) => setHideTerminal(e.target.checked)}
                sx={{ py: 0.25 }}
              />
            }
            label={
              <Typography variant="caption" color="text.secondary">
                出発のみ表示
              </Typography>
            }
          />
        )}
      </Box>

      {rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
          この停留所に停まる便がありません
        </Typography>
      ) : (
        <Box sx={{ overflowY: 'auto', flex: 1 }}>
          <Table size="small" stickyHeader>
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 62 }}>発</TableCell>
                <TableCell>行先</TableCell>
                <TableCell sx={{ width: 66 }}>系統</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r, i) => {
                const isNext = i === nextIndex
                return (
                  <TableRow
                    key={`${r.tripNo}-${i}`}
                    ref={isNext ? nextRef : undefined}
                    sx={{
                      bgcolor: isNext ? 'primary.light' : undefined,
                      opacity: r.absMin < nowMin ? 0.45 : 1,
                    }}
                  >
                    <TableCell sx={{ fontFamily: 'monospace', fontWeight: isNext ? 700 : 400, whiteSpace: 'nowrap' }}>
                      {r.day > 0 && <Box component="span" sx={{ fontSize: 10, mr: 0.25 }}>翌</Box>}
                      {r.departure}
                    </TableCell>
                    <TableCell sx={{ lineHeight: 1.3 }}>
                      {/* この停留所が終点の便は行先が自分自身になり、同じ名前が並んで読みにくい */}
                      {r.isTerminal ? '当停留所止まり' : (r.destination ?? '—')}
                      {/* 臨時便は本便の経路に相乗りするので、行先だけでは通常運行と区別が付かない */}
                      {r.isExtra && (
                        <Chip label="臨時" size="small" color="warning"
                          sx={{ ml: 0.5, height: 16, fontSize: 9 }} />
                      )}
                      {/* 終点は発時刻が無いので着時刻をこの列に出している。その旨をバッジで示す */}
                      {r.isTerminal && <Chip label="終点" size="small" sx={{ ml: 0.5, height: 16, fontSize: 9 }} />}
                    </TableCell>
                    <TableCell sx={{ fontFamily: 'monospace', fontSize: 11, color: 'text.secondary' }}>
                      {r.tripNo}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </Box>
      )}
    </Box>
  )
}
