'use client'
import { useState } from 'react'
import { MapContainer, TileLayer, Marker, Popup, Tooltip, Polyline } from 'react-leaflet'
import { divIcon } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import { useTripPositions } from '@/hooks/useTripPositions'
import { useFocusedTrip } from '@/hooks/useFocusedTrip'
import { useLines } from '@/hooks/useLines'
import { useLineShapes } from '@/hooks/useLineShapes'
import type { TripPosition } from '@sendai/types'

/** 仙台中心部（南北線・東西線・東北大各キャンパスが収まる範囲） */
const CENTER: [number, number] = [38.2600, 140.8700]
const ZOOM = 13

/** 走行インスタンスの一意キー */
function keyOf(trip: TripPosition): string {
  return `${trip.tripId}-${trip.serviceDayOffset ?? 0}`
}

/** HTML 特殊文字のエスケープ */
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * マーカーの丸に出す文字。地下鉄の便名（NWS001）は利用者に意味が無いので行先を出す。
 * 丸に収まるよう先頭2文字に切る（八木山動物公園 → 八木）。行先が無い便は便名で代用する。
 */
function markerLabel(trip: TripPosition): string {
  const dest = trip.destination?.trim()
  if (!dest) return trip.tripNo.slice(0, 3)
  return dest.length <= 2 ? dest : dest.slice(0, 2)
}

// 色丸アイコンの直径。重なり回避の縦シフト量にも使う
const ICON_D = 24

/** 運行種別ごとのマーカー色。路線色が取れないときのフォールバック */
const TYPE_COLOR: Record<string, string> = {
  subway:     '#2563eb',
  campus_bus: '#16a34a',
  shuttle:    '#0891b2',
  special:    '#a855f7',
}

// 車両アイコン生成＝色丸＋行先の白文字。丸の色は路線色に合わせる。
// stackIndex: 同一地点に複数ピンがあるとき、重ならないよう上下にずらす段数
function createTripIcon(trip: TripPosition, lineColor: string | undefined, stackIndex = 0) {
  const color =
    lineColor ??
    TYPE_COLOR[trip.tripType ?? ''] ??
    (trip.status === 'running' ? '#22c55e' : trip.status === 'approaching' ? '#f59e0b' : '#64748b')

  // 段数ぶん下にずらす。ずらしは CSS transform ではなく iconAnchor で行う。
  // transform だと Leaflet のクリック領域(ラッパー要素)は点に残り、重なった別便に
  // タッチ判定が奪われる。iconAnchor なら要素ごと動くのでクリック領域がアイコンに厳密追従する。
  const dy = stackIndex * ICON_D
  // 連結線は丸の上端から実位置(点)まで伸ばす（bottom:100% で丸の直上に配置）
  const connector = dy > 0
    ? `<div style="position:absolute;left:${ICON_D / 2 - 0.5}px;bottom:100%;width:1px;height:${dy}px;background:${color};opacity:.5"></div>`
    : ''
  const html = `${connector}<div style="width:${ICON_D}px;height:${ICON_D}px;border-radius:50%;background:${color};
      display:flex;align-items:center;justify-content:center;color:#fff;font:600 10px/1.1 sans-serif;
      box-shadow:0 0 0 2px #fff;text-align:center">${esc(markerLabel(trip))}</div>`

  return divIcon({
    html,
    className: '',
    iconSize: [ICON_D, ICON_D],
    iconAnchor: [ICON_D / 2, ICON_D / 2 - dy],
  })
}

/**
 * 同一地点に重なるピンへ縦シフトの段数を割り当てる。
 * 緯度経度を約 0.0005 度（≒40〜55m）の格子に丸めてバケット化し、
 * 同一バケット内で安定順に 0,1,2… を振る（テキストが重なって読めないのを防ぐ）。
 */
function stackIndices(trips: TripPosition[]): Map<string, number> {
  const grid = (n: number) => Math.round(n * 2000) / 2000
  const buckets = new Map<string, TripPosition[]>()
  for (const t of trips) {
    const k = `${grid(t.lat as number)},${grid(t.lon as number)}`
    if (!buckets.has(k)) buckets.set(k, [])
    buckets.get(k)!.push(t)
  }
  const out = new Map<string, number>()
  for (const list of buckets.values()) {
    list.sort((a, b) => keyOf(a).localeCompare(keyOf(b))) // 描画ごとに段が入れ替わらないよう固定
    list.forEach((t, i) => out.set(keyOf(t), i))
  }
  return out
}

/** 区間・時刻の表示 */
function TripDetail({ trip }: { trip: TripPosition }) {
  return (
    <div style={{ fontSize: 12, lineHeight: 1.6 }}>
      <div><strong>{trip.destination ? `${trip.destination}行` : trip.tripNo}</strong></div>
      {trip.lineName && <div style={{ color: '#64748b' }}>{trip.lineName}</div>}
      <div>{trip.lastDepartedStop ?? '—'} → {trip.nextArrivalStop ?? '—'}</div>
      <div style={{ fontFamily: 'monospace' }}>
        {trip.lastDepartedTime ?? '--:--'} / {trip.nextTime ?? '--:--'}
        {trip.nextTimeKind === 'pass' ? '(通)' : ''}
      </div>
      <div style={{ color: '#94a3b8', fontSize: 11 }}>{trip.tripNo} / status: {trip.status}</div>
    </div>
  )
}

/** 車両マーカー群 */
function TripMarkers({ trips, lineColor }: { trips: TripPosition[]; lineColor: Map<number, string> }) {
  const stacks = stackIndices(trips)
  // マーカータップした便名を時刻照会（右メニュー）へプリセットする
  const { setFocusedTrip } = useFocusedTrip()
  return (
    <>
      {trips.map((trip) => (
        <Marker
          key={keyOf(trip)}
          position={[trip.lat!, trip.lon!]}
          icon={createTripIcon(
            trip,
            trip.lineId != null ? lineColor.get(trip.lineId) : undefined,
            stacks.get(keyOf(trip)) ?? 0,
          )}
          eventHandlers={{ click: () => setFocusedTrip(trip.tripNo) }}
        >
          <Tooltip direction="top" offset={[0, -8]} opacity={0.95}>
            <span style={{ fontSize: 11 }}>
              {trip.destination ? `${trip.destination}行` : trip.tripNo}
              {trip.lineName ? ` (${trip.lineName})` : ''}
            </span>
          </Tooltip>
          <Popup><TripDetail trip={trip} /></Popup>
        </Marker>
      ))}
    </>
  )
}

export default function MapClient() {
  const { positions, loading, error, lastUpdated } = useTripPositions()
  const { lines } = useLines()
  const { shapes } = useLineShapes(lines.map((l) => l.lineId))
  const [showLines, setShowLines] = useState(true)

  const lineColor = new Map(lines.map((l) => [l.lineId, l.lineColor ?? '#475569']))
  const activeTrips = positions.filter((p) => p.lat != null && p.lon != null)

  return (
    <Box sx={{ position: 'absolute', inset: 0 }}>
      <MapContainer center={CENTER} zoom={ZOOM} style={{ width: '100%', height: '100%' }} zoomControl={false}>
        {/* 地理院タイル（路線ポリラインは OSM 由来のため ODbL の出典表示が必要） */}
        <TileLayer
          url="https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png"
          attribution='<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a> | 路線データ &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          maxZoom={18}
        />

        {showLines && shapes.map((s) => (
          <Polyline
            key={s.lineId}
            positions={s.coords}
            pathOptions={{ color: lineColor.get(s.lineId) ?? '#475569', weight: 3, opacity: 0.8 }}
          />
        ))}

        <TripMarkers trips={activeTrips} lineColor={lineColor} />
      </MapContainer>

      {/* 状態表示（ラベルと値のみ） */}
      <Box sx={{ position: 'absolute', top: 8, left: 8, zIndex: 1000, display: 'flex', gap: 0.5, alignItems: 'center' }}>
        <Chip size="small" label={`${activeTrips.length} 便`} sx={{ fontFamily: 'monospace' }} />
        {loading && <Chip size="small" label="更新中" />}
        {error && <Chip size="small" color="error" label={error} />}
        {lastUpdated && (
          <Chip size="small" variant="outlined" sx={{ fontFamily: 'monospace' }}
            label={lastUpdated.toLocaleTimeString('ja-JP', { hour12: false })} />
        )}
        <Chip
          size="small"
          variant={showLines ? 'filled' : 'outlined'}
          label="路線"
          onClick={() => setShowLines((v) => !v)}
          sx={{ cursor: 'pointer' }}
        />
      </Box>
    </Box>
  )
}
