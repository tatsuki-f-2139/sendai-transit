'use client'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import TextField from '@mui/material/TextField'
import Button from '@mui/material/Button'
import InputAdornment from '@mui/material/InputAdornment'
import IconButton from '@mui/material/IconButton'
import CircularProgress from '@mui/material/CircularProgress'
import Chip from '@mui/material/Chip'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import Table from '@mui/material/Table'
import TableHead from '@mui/material/TableHead'
import TableBody from '@mui/material/TableBody'
import TableRow from '@mui/material/TableRow'
import TableCell from '@mui/material/TableCell'
import CloseIcon from '@mui/icons-material/Close'
import { useTripPositions } from '@/hooks/useTripPositions'
import { useFocusedTrip } from '@/hooks/useFocusedTrip'
import type { TripPosition } from '@sendai/types'

/** /api/timetable/search の候補1件 */
interface SearchCandidate {
  tripId: number
  tripNo: string
  tripType: string | null
  lineId: number | null
  lineName: string | null
  isActive: boolean
  stopCount: number
  fromName: string | null
  toName: string | null
  fromTime: string | null
  toTime: string | null
}

/** /api/timetable/trips/:id の停車1件 */
interface LookupStop {
  id: number
  stopSequence: number
  stopName: string | null
  arrivalTime: string | null
  arrivalDay: number
  departureTime: string | null
  departureDay: number
  stopType: string | null
}

/** 日付をまたいだ最初の時刻に付ける印（幅の狭い PC パネルで使う） */
const CROSS = '㋵'

/**
 * 停留所名の表示用短縮。冗長な接尾辞を落とし、5文字以上は先頭4文字に切り詰める。
 * PC・スマホ共通で使う。
 */
function shortStop(name: string): string {
  const abbr = name
    .replace(/キャンパス$/, '')
    .replace(/前$/, '')
  return abbr.slice(0, 4)
}

function toSec(time: string): number {
  const [h, m, s] = time.split(':').map(Number)
  return h * 3600 + m * 60 + (s || 0)
}

/** 日跨ぎ接頭辞（0=なし / 1=翌 / 2=翌々 / それ以上=+n日）。幅に余裕のあるスマホで使う */
function dayPrefix(day: number): string {
  return day === 0 ? '' : day === 1 ? '翌' : day === 2 ? '翌々' : `+${day}日 `
}

/**
 * 所定時刻＋日数に遅延(分)を足した予想時刻。秒は :00 でも表示する。
 * 絶対日(day)と HH:MM:SS を返す（day は表示側で翌/翌々 or ㋵ に使う）。
 */
function predParts(time: string, day: number, minutes: number): { day: number; hhmmss: string } {
  const total = toSec(time) + day * 86400 + minutes * 60
  const d = Math.floor(total / 86400)
  const rest = ((total % 86400) + 86400) % 86400
  const p2 = (n: number) => String(n).padStart(2, '0')
  return { day: d, hhmmss: `${p2(Math.floor(rest / 3600))}:${p2(Math.floor((rest % 3600) / 60))}:${p2(rest % 60)}` }
}

/**
 * 日付をまたいだ「最初の時刻」に印を付けるためのフラグ配列（着/発それぞれ）。
 * 着→発→次駅…の時刻順に見て、直前の時刻より絶対日が大きくなった最初の時刻を true にする。
 * dayAt は各時刻の絶対日を返す（所定＝day フィールド、予想＝遅延加算後の日）。無い時刻は null。
 */
function crossMarks(
  stops: LookupStop[],
  dayAt: (s: LookupStop, kind: 'arr' | 'dep') => number | null,
): { arr: boolean[]; dep: boolean[] } {
  const arr = stops.map(() => false)
  const dep = stops.map(() => false)
  let prev: number | null = null
  stops.forEach((s, i) => {
    const a = dayAt(s, 'arr')
    if (a != null) { if (prev != null && a > prev) arr[i] = true; prev = a }
    const d = dayAt(s, 'dep')
    if (d != null) { if (prev != null && d > prev) dep[i] = true; prev = d }
  })
  return { arr, dep }
}

/**
 * 選択中の便インスタンスに効いている遅延（分＋対象停留所）。
 * 遅延は GTFS-RT TripUpdate を取り込んだ便にだけ付く（未取込なら null）。
 */
function findDelay(positions: TripPosition[], tripId: number, depDate: string): { minutes: number; stop: string | null } | null {
  const p = positions.find(
    (t) => t.tripId === tripId && t.delay?.depDate === depDate && !t.delay?.held && t.delay?.minutes != null,
  )
  if (!p?.delay || p.delay.minutes == null) return null
  return { minutes: p.delay.minutes, stop: p.delay.stop ?? null }
}

/**
 * 時刻照会。便名の部分一致検索→候補選択→照会でリスト表示。
 * wide=true（スマホの全幅 Drawer）は日跨ぎを翌/翌々で表記、
 * wide=false（PC の狭いパネル）は日付をまたいだ最初の時刻に ㋵ を付ける。
 */
export function TimetableLookup({ wide }: { wide: boolean }) {
  const { positions } = useTripPositions()
  const { tripNo: focusedTripNo } = useFocusedTrip()
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }) // YYYY-MM-DD

  const [query, setQuery] = useState('')
  const [depDate, setDepDate] = useState(today)
  const [cands, setCands] = useState<SearchCandidate[]>([])
  const [searching, setSearching] = useState(false)
  const [searchMsg, setSearchMsg] = useState<string | null>(null)
  const [picked, setPicked] = useState<SearchCandidate | null>(null)

  const [stops, setStops] = useState<LookupStop[] | null>(null)
  const [looking, setLooking] = useState(false)
  const [lookupErr, setLookupErr] = useState<string | null>(null)

  // マップで便を選択したら便名をプリセット（候補・確定はリセット）
  useEffect(() => {
    if (!focusedTripNo) return
    setQuery(focusedTripNo)
    setPicked(null)
    setStops(null)
  }, [focusedTripNo])

  // 打鍵ごとの検索が前後して古い結果で上書きされないよう、最新リクエストのみ反映する
  const reqSeq = useRef(0)
  const search = useCallback(async (q: string) => {
    const term = q.trim()
    if (!term) { setCands([]); setSearchMsg(null); return }
    const seq = ++reqSeq.current
    setSearching(true); setSearchMsg(null)
    try {
      const r = await fetch(`/api/timetable/search?q=${encodeURIComponent(term)}`)
      const j = await r.json()
      if (seq !== reqSeq.current) return // より新しい検索が走っている＝この結果は破棄
      if (j.ok) {
        setCands(j.data)
        setSearchMsg(j.data.length ? null : '該当する便名がありません')
      } else setSearchMsg(j.error?.message ?? '検索に失敗しました')
    } catch (e) {
      if (seq !== reqSeq.current) return
      setSearchMsg(e instanceof Error ? e.message : '検索に失敗しました')
    } finally {
      if (seq === reqSeq.current) setSearching(false)
    }
  }, [])

  // 入力の変化でデバウンス検索。確定済み候補と一致する間は候補を出さない
  useEffect(() => {
    if (picked && picked.tripNo === query) return
    const id = setTimeout(() => search(query), 250)
    return () => clearTimeout(id)
  }, [query, picked, search])

  // ユーザーが便名を打ち直したら確定候補と照会結果を捨てる（プログラム的な setQuery とは区別）
  const onQueryChange = (v: string) => {
    setQuery(v); setPicked(null); setStops(null)
  }

  const clearQuery = () => {
    setQuery(''); setCands([]); setSearchMsg(null); setPicked(null); setStops(null)
  }

  // 候補確定。query を便名に揃えることで再検索（候補の再展開）を止める
  const pick = (c: SearchCandidate) => {
    reqSeq.current++ // 進行中の検索結果で候補が再表示されるのを防ぐ
    setPicked(c)
    setQuery(c.tripNo)
    setCands([])
    setStops(null)
    setLookupErr(null)
  }

  const lookup = useCallback(async () => {
    if (!picked) return
    setLooking(true); setLookupErr(null)
    try {
      const r = await fetch(`/api/timetable/trips/${picked.tripId}`)
      const j = await r.json()
      if (j.ok) setStops(j.data.stops)
      else setLookupErr(j.error?.message ?? '照会に失敗しました')
    } catch (e) {
      setLookupErr(e instanceof Error ? e.message : '照会に失敗しました')
    } finally { setLooking(false) }
  }, [picked])

  // 照会中の便インスタンスの遅延（マップで遅延表示中のときだけ非 null）
  const delay = useMemo(
    () => (picked ? findDelay(positions, picked.tripId, depDate) : null),
    [positions, picked, depDate],
  )
  const delayMin = delay?.minutes ?? null
  const delayed = delayMin != null && delayMin > 0

  // 日付をまたいだ最初の時刻の印（PC の狭いパネルのみ）。所定は day フィールド、予想は遅延加算後の日で判定
  const schedMarks = useMemo(
    () => (stops && !wide
      ? crossMarks(stops, (s, k) =>
          k === 'arr' ? (s.arrivalTime != null ? s.arrivalDay : null) : (s.departureTime != null ? s.departureDay : null))
      : null),
    [stops, wide],
  )
  const predMarks = useMemo(
    () => (stops && !wide && delayed
      ? crossMarks(stops, (s, k) => {
          const t = k === 'arr' ? s.arrivalTime : s.departureTime
          const day = k === 'arr' ? s.arrivalDay : s.departureDay
          return t != null ? predParts(t, day, delayMin as number).day : null
        })
      : null),
    [stops, wide, delayed, delayMin],
  )

  // 候補の始終着停留所名も略称で表示（全デバイス）
  const summary = (c: SearchCandidate) =>
    `${c.fromName ? shortStop(c.fromName) : '?'} ${c.fromTime ?? ''} → ${c.toName ? shortStop(c.toName) : '?'} ${c.toTime ?? ''}`

  return (
    <Box sx={{ p: 1.5, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {/* 便名（部分一致・クリア❌付き） */}
      <TextField
        label="便名（部分一致）"
        size="small"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        inputProps={{ style: { fontFamily: 'monospace' } }}
        InputProps={{
          endAdornment: query ? (
            <InputAdornment position="end">
              <IconButton size="small" aria-label="入力をクリア" onClick={clearQuery} edge="end">
                <CloseIcon fontSize="small" />
              </IconButton>
            </InputAdornment>
          ) : undefined,
        }}
      />

      {/* 始発日（当日プリセット） */}
      <TextField
        label="始発日"
        type="date"
        size="small"
        value={depDate}
        onChange={(e) => setDepDate(e.target.value)}
        InputLabelProps={{ shrink: true }}
      />

      {searching && <CircularProgress size={18} />}
      {searchMsg && <Typography variant="caption" color="text.secondary">{searchMsg}</Typography>}

      {/* 候補一覧（同一便名を始発〜終着で区別して選ばせる） */}
      {cands.length > 0 && (
        <List dense disablePadding sx={{ border: 1, borderColor: 'divider', borderRadius: 1, maxHeight: 240, overflowY: 'auto' }}>
          {cands.map((c) => (
            <ListItemButton
              key={c.tripId}
              onClick={() => pick(c)}
              sx={{ display: 'block', py: 0.75, borderBottom: '1px solid', borderColor: 'divider' }}
            >
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
                <Typography variant="body2" fontFamily="monospace" fontWeight={700} color="primary.main">
                  {c.tripNo}
                </Typography>
                {c.lineName && <Chip label={c.lineName} size="small" sx={{ height: 16, fontSize: 9 }} />}
                {!c.isActive && <Chip label="在線非表示" size="small" variant="outlined" sx={{ height: 16, fontSize: 9 }} />}
                <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto', fontFamily: 'monospace' }}>
                  {c.stopCount}駅
                </Typography>
              </Box>
              <Typography variant="caption" color="text.primary" sx={{ display: 'block', fontFamily: 'monospace' }}>
                {summary(c)}
              </Typography>
            </ListItemButton>
          ))}
        </List>
      )}

      {/* 確定した候補＋照会ボタン */}
      {picked && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Chip
            label={`${picked.tripNo}（${picked.fromName ?? '?'}→${picked.toName ?? '?'}）`}
            size="small"
            color="primary"
            variant="outlined"
            sx={{ fontFamily: 'monospace', maxWidth: '100%' }}
          />
          <Button variant="contained" size="small" onClick={lookup} disabled={looking} sx={{ ml: 'auto' }}>
            {looking ? <CircularProgress size={16} color="inherit" /> : '照会'}
          </Button>
        </Box>
      )}

      {lookupErr && <Typography variant="caption" color="error">{lookupErr}</Typography>}

      {/* 時刻表リスト（editor 同様に stop_sequence 昇順） */}
      {stops && (
        <Box>
          {delayed && (
            <Typography variant="caption" sx={{ color: '#ea580c', fontWeight: 700, display: 'block', mb: 0.5 }}>
              遅延 +{delayMin}分{delay?.stop ? `（${delay.stop}）` : ''}
            </Typography>
          )}
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell sx={{ px: 0.5 }} align="center">停留所名</TableCell>
                <TableCell sx={{ px: 0.5 }} align="center">着</TableCell>
                <TableCell sx={{ px: 0.5 }} align="center">発(通)</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {stops.map((s, i) => (
                <StopRow
                  key={s.id}
                  stop={s}
                  wide={wide}
                  delayMin={delayMin}
                  schedArrMark={schedMarks?.arr[i] ?? false}
                  schedDepMark={schedMarks?.dep[i] ?? false}
                  predArrMark={predMarks?.arr[i] ?? false}
                  predDepMark={predMarks?.dep[i] ?? false}
                />
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
    </Box>
  )
}

/** 1停留所の行。遅延があれば同一行の二段目にオレンジで加算時刻を出す（所定は取り消し線） */
function StopRow({ stop, wide, delayMin, schedArrMark, schedDepMark, predArrMark, predDepMark }: {
  stop: LookupStop
  wide: boolean
  delayMin: number | null
  schedArrMark: boolean
  schedDepMark: boolean
  predArrMark: boolean
  predDepMark: boolean
}) {
  const name = stop.stopName ?? '—'
  const shown = shortStop(name)
  const isPass = stop.stopType === 'pass'
  const delayed = delayMin != null && delayMin > 0

  // 所定時刻の表示: 幅のあるスマホは翌/翌々を冠し、狭い PC は日跨ぎ初回に ㋵
  const schedText = (time: string, day: number, mark: boolean) =>
    wide ? `${dayPrefix(day)}${time}` : `${mark ? CROSS + ' ' : ''}${time}`
  // 予想時刻（遅延加算）: 同様に翌/翌々 or ㋵
  const predText = (time: string, day: number, mark: boolean) => {
    const p = predParts(time, day, delayMin as number)
    return wide ? `${dayPrefix(p.day)}${p.hhmmss}` : `${mark ? CROSS + ' ' : ''}${p.hhmmss}`
  }

  const timeCell = (time: string | null, day: number, schedMark: boolean, predMark: boolean) => (
    <TableCell align="right" sx={{ px: 0.5, whiteSpace: 'nowrap', color: isPass ? 'text.disabled' : 'text.primary' }}>
      {time ? (
        <>
          <Box
            component="span"
            sx={{
              fontFamily: 'monospace', fontSize: 12,
              textDecoration: delayed ? 'line-through' : undefined,
              color: delayed ? 'text.disabled' : undefined,
            }}
          >
            {schedText(time, day, schedMark)}
          </Box>
          {delayed && (
            <Box component="span" sx={{ display: 'block', fontFamily: 'monospace', fontSize: 12, fontWeight: 700, color: '#ea580c' }}>
              {predText(time, day, predMark)}
            </Box>
          )}
        </>
      ) : (
        <Box component="span" sx={{ color: 'text.disabled' }}>—</Box>
      )}
    </TableCell>
  )

  return (
    <TableRow>
      <TableCell sx={{ px: 0.5 }}>
        <Typography variant="body2" sx={{ color: isPass ? 'text.disabled' : 'text.primary' }} title={name}>
          {shown}
        </Typography>
      </TableCell>
      {timeCell(stop.arrivalTime, stop.arrivalDay, schedArrMark, predArrMark)}
      {timeCell(stop.departureTime, stop.departureDay, schedDepMark, predDepMark)}
    </TableRow>
  )
}
