'use client'
import { useState, useEffect, useCallback } from 'react'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import Select from '@mui/material/Select'
import MenuItem from '@mui/material/MenuItem'
import FormControl from '@mui/material/FormControl'
import InputLabel from '@mui/material/InputLabel'
import Alert from '@mui/material/Alert'
import CircularProgress from '@mui/material/CircularProgress'
import Table from '@mui/material/Table'
import TableHead from '@mui/material/TableHead'
import TableBody from '@mui/material/TableBody'
import TableRow from '@mui/material/TableRow'
import TableCell from '@mui/material/TableCell'
import TextField from '@mui/material/TextField'
import IconButton from '@mui/material/IconButton'
import Button from '@mui/material/Button'
import Tooltip from '@mui/material/Tooltip'
import Chip from '@mui/material/Chip'
import Paper from '@mui/material/Paper'
import Dialog from '@mui/material/Dialog'
import DialogTitle from '@mui/material/DialogTitle'
import DialogContent from '@mui/material/DialogContent'
import DialogActions from '@mui/material/DialogActions'
import Stack from '@mui/material/Stack'
import SaveIcon from '@mui/icons-material/Save'
import DeleteIcon from '@mui/icons-material/Delete'
import AddIcon from '@mui/icons-material/Add'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import MyLocationIcon from '@mui/icons-material/MyLocation'
import { useApiLines as useLines } from '@/hooks/useApiLines'

interface Stop {
  lineStopId: number
  stopId: number | null
  stopName: string | null
  stopOrder: number
  lat: number | null
  lon: number | null
  positionOnLine: number | null
  distanceToLineM: number | null
}

export default function LinesEditorPage() {
  const { lines, loading: linesLoading, refresh: refreshLines } = useLines()
  const [selectedLine, setSelectedLine] = useState('')
  const [stops, setStops] = useState<Stop[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<number | null>(null)
  const [snapping, setSnapping] = useState(false)
  const [snapResult, setSnapResult] = useState<string | null>(null)

  // 路線新規作成ダイアログ
  const [newLineOpen, setNewLineOpen] = useState(false)
  const [newLine, setNewLine] = useState({ lineName: '', lineCode: '', lineColor: '#3b82f6', operator: '' })
  const [creatingLine, setCreatingLine] = useState(false)

  // 停留所の新規追加ダイアログ
  const [newStopOpen, setNewStopOpen] = useState(false)
  const [newStop, setNewStop] = useState({ stopName: '', stopOrder: 1, lat: '', lon: '', stopCode: '' })
  const [creatingStop, setCreatingStop] = useState(false)

  const loadStops = useCallback(() => {
    if (!selectedLine) return
    setLoading(true)
    setError(null)
    fetch(`/api/lines/${selectedLine}/stops`)
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) setStops(j.data)
        else setError(j.error?.message ?? 'error')
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [selectedLine])

  useEffect(() => { loadStops() }, [loadStops])

  // 路線新規作成
  const createLine = async () => {
    if (!newLine.lineName.trim()) return
    setCreatingLine(true)
    try {
      const res = await fetch('/api/lines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newLine),
      })
      const j = await res.json()
      if (j.ok) {
        setNewLineOpen(false)
        setNewLine({ lineName: '', lineCode: '', lineColor: '#3b82f6', operator: '' })
        refreshLines() // 路線一覧のみ再取得（全画面 reload しない）
      } else setError(j.error?.message ?? 'error')
    } finally {
      setCreatingLine(false)
    }
  }

  // 停留所の新規追加
  const createStop = async () => {
    if (!newStop.stopName.trim() || !selectedLine) return
    setCreatingStop(true)
    try {
      const res = await fetch(`/api/lines/${selectedLine}/stops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stopName:  newStop.stopName,
          stopOrder: newStop.stopOrder,
          stopLat:   newStop.lat ? Number(newStop.lat) : undefined,
          stopLon:   newStop.lon ? Number(newStop.lon) : undefined,
          stopCode:  newStop.stopCode || undefined,
        }),
      })
      const j = await res.json()
      if (j.ok) {
        setNewStopOpen(false)
        setNewStop({ stopName: '', stopOrder: stops.length + 1, lat: '', lon: '', stopCode: '' })
        loadStops()
      } else setError(j.error?.message ?? 'error')
    } finally {
      setCreatingStop(false)
    }
  }

  const saveStop = async (s: Stop) => {
    await fetch(`/api/lines/${selectedLine}/stops/${s.lineStopId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stopLat: s.lat, stopLon: s.lon, stopOrder: s.stopOrder, positionOnLine: s.positionOnLine }),
    })
    setSaved(s.lineStopId)
    setTimeout(() => setSaved(null), 2000)
  }

  // 駅スナップ: 線形(geometry_json)への投影で position_on_line を自動計算（サーバー側 JS 計算）
  const snapStops = async () => {
    if (!selectedLine) return
    setSnapping(true)
    setSnapResult(null)
    try {
      const res = await fetch(`/api/lines/${selectedLine}/snap-stops`, { method: 'POST' })
      const j = await res.json()
      if (j.ok) {
        const d = j.data
        setSnapResult(`完了: ${d.snapped}停留所をスナップ / 未設定: ${d.notSnapped}駅 / 最大乖離: ${d.maxDistanceM ? Number(d.maxDistanceM).toFixed(0) + 'm' : '—'}`)
        loadStops()
      } else {
        setError(j.error?.message ?? 'スナップ失敗')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'error')
    } finally {
      setSnapping(false)
    }
  }

  const deleteStop = async (id: number) => {
    if (!confirm('この停留所を削除しますか？')) return
    await fetch(`/api/lines/${selectedLine}/stops/${id}`, { method: 'DELETE' })
    loadStops()
  }

  const updateStop = (id: number, patch: Partial<Stop>) =>
    setStops((prev) => prev.map((s) => s.lineStopId === id ? { ...s, ...patch } : s))

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
        <Typography variant="h6" fontWeight={700}>路線・停留所エディタ</Typography>
        <Button variant="outlined" startIcon={<AddIcon />} size="small" onClick={() => setNewLineOpen(true)}>
          路線を新規作成
        </Button>
      </Box>

      <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', mb: 3, flexWrap: 'wrap' }}>
        <FormControl size="small" sx={{ minWidth: 240 }}>
          <InputLabel>路線を選択</InputLabel>
          <Select value={selectedLine} label="路線を選択"
            onChange={(e) => setSelectedLine(e.target.value)}
          >
            {lines.map((l) => (
              <MenuItem key={l.lineId} value={String(l.lineId)}>{l.lineName}</MenuItem>
            ))}
          </Select>
        </FormControl>
        {selectedLine && (
          <>
            <Button variant="contained" startIcon={<AddIcon />} size="small"
              onClick={() => { setNewStop((p) => ({ ...p, stopOrder: stops.length + 1 })); setNewStopOpen(true) }}
            >
              停留所を追加
            </Button>
            <Tooltip title="路線形状(geometry_data)に基づき各停留所のposition_on_lineを自動計算する。車両位置の路線沿い按分に必要。">
              <span>
                <Button
                  variant="outlined"
                  color="secondary"
                  startIcon={snapping ? <CircularProgress size={14} color="inherit" /> : <MyLocationIcon />}
                  size="small"
                  onClick={snapStops}
                  disabled={snapping}
                >
                  停留所を路線にスナップ
                </Button>
              </span>
            </Tooltip>
          </>
        )}
      </Box>

      {error     && <Alert severity="error"   sx={{ mb: 1 }} onClose={() => setError(null)}>{error}</Alert>}
      {snapResult && <Alert severity="success" sx={{ mb: 1 }} onClose={() => setSnapResult(null)}>{snapResult}</Alert>}
      {loading && <CircularProgress size={24} sx={{ display: 'block', mb: 2 }} />}

      {stops.length > 0 && (
        <Paper variant="outlined">
          <Table size="small" stickyHeader>
            <TableHead>
              <TableRow>
                <TableCell>順</TableCell>
                <TableCell>停留所名</TableCell>
                <TableCell>緯度</TableCell>
                <TableCell>経度</TableCell>
                <TableCell>position_on_line</TableCell>
                <TableCell>線形距離(m)</TableCell>
                <TableCell width={80} />
              </TableRow>
            </TableHead>
            <TableBody>
              {stops.map((s) => (
                <TableRow key={s.lineStopId} hover>
                  <TableCell>
                    <TextField value={s.stopOrder} type="number" size="small" variant="standard"
                      onChange={(e) => updateStop(s.lineStopId, { stopOrder: Number(e.target.value) })}
                      inputProps={{ style: { width: 40, fontSize: 12 } }}
                    />
                  </TableCell>
                  <TableCell>
                    <Typography variant="body2">{s.stopName ?? '—'}</Typography>
                    {s.stopId && <Typography variant="caption" color="text.secondary">id:{s.stopId}</Typography>}
                  </TableCell>
                  <TableCell>
                    <TextField value={s.lat ?? ''} type="number" size="small" variant="standard"
                      onChange={(e) => updateStop(s.lineStopId, { lat: Number(e.target.value) || null })}
                      inputProps={{ style: { width: 90, fontSize: 12 } }}
                    />
                  </TableCell>
                  <TableCell>
                    <TextField value={s.lon ?? ''} type="number" size="small" variant="standard"
                      onChange={(e) => updateStop(s.lineStopId, { lon: Number(e.target.value) || null })}
                      inputProps={{ style: { width: 90, fontSize: 12 } }}
                    />
                  </TableCell>
                  <TableCell>
                    {s.positionOnLine != null
                      ? <Chip label={s.positionOnLine.toFixed(4)} size="small" color="primary" variant="outlined" />
                      : <Typography variant="caption" color="text.secondary">未計算</Typography>}
                  </TableCell>
                  <TableCell>
                    {s.distanceToLineM != null ? `${s.distanceToLineM.toFixed(0)}m` : '—'}
                  </TableCell>
                  <TableCell>
                    {saved === s.lineStopId
                      ? <CheckCircleIcon fontSize="small" color="success" />
                      : <Tooltip title="保存"><IconButton size="small" color="primary" onClick={() => saveStop(s)}><SaveIcon fontSize="inherit" /></IconButton></Tooltip>
                    }
                    <Tooltip title="削除">
                      <IconButton size="small" color="error" onClick={() => deleteStop(s.lineStopId)}>
                        <DeleteIcon fontSize="inherit" />
                      </IconButton>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Paper>
      )}
      {!loading && selectedLine && stops.length === 0 && (
        <Typography color="text.secondary">この路線には停留所データがありません。「停留所を追加」で追加してください。</Typography>
      )}

      {/* 路線新規作成ダイアログ */}
      <Dialog open={newLineOpen} onClose={() => setNewLineOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>路線を新規作成</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField label="路線名 *" value={newLine.lineName} onChange={(e) => setNewLine((p) => ({ ...p, lineName: e.target.value }))} size="small" fullWidth />
            <TextField label="路線コード" value={newLine.lineCode} onChange={(e) => setNewLine((p) => ({ ...p, lineCode: e.target.value }))} size="small" fullWidth placeholder="例: JR_NEMURO" />
            <TextField label="運営会社" value={newLine.operator} onChange={(e) => setNewLine((p) => ({ ...p, operator: e.target.value }))} size="small" fullWidth />
            <TextField label="色 (#RRGGBB)" value={newLine.lineColor} onChange={(e) => setNewLine((p) => ({ ...p, lineColor: e.target.value }))} size="small" fullWidth />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNewLineOpen(false)}>キャンセル</Button>
          <Button variant="contained" onClick={createLine} disabled={creatingLine || !newLine.lineName.trim()}>
            {creatingLine ? <CircularProgress size={16} color="inherit" /> : '作成'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* 停留所の新規追加ダイアログ */}
      <Dialog open={newStopOpen} onClose={() => setNewStopOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>停留所を追加</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField label="停留所名 *" value={newStop.stopName} onChange={(e) => setNewStop((p) => ({ ...p, stopName: e.target.value }))} size="small" fullWidth />
            <TextField label="路線上の順序" value={newStop.stopOrder} type="number" onChange={(e) => setNewStop((p) => ({ ...p, stopOrder: Number(e.target.value) }))} size="small" fullWidth />
            <TextField label="停留所コード" value={newStop.stopCode} onChange={(e) => setNewStop((p) => ({ ...p, stopCode: e.target.value }))} size="small" fullWidth />
            <TextField label="緯度" value={newStop.lat} onChange={(e) => setNewStop((p) => ({ ...p, lat: e.target.value }))} size="small" fullWidth type="number" />
            <TextField label="経度" value={newStop.lon} onChange={(e) => setNewStop((p) => ({ ...p, lon: e.target.value }))} size="small" fullWidth type="number" />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setNewStopOpen(false)}>キャンセル</Button>
          <Button variant="contained" onClick={createStop} disabled={creatingStop || !newStop.stopName.trim()}>
            {creatingStop ? <CircularProgress size={16} color="inherit" /> : '追加'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  )
}
