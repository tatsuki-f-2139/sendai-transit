'use client'
import { useEffect, useMemo, useState } from 'react'
import { MapContainer, TileLayer, Marker, Polyline, useMap, useMapEvents } from 'react-leaflet'
import { divIcon, latLngBounds } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import Box from '@mui/material/Box'
import Chip from '@mui/material/Chip'
import { useTripPositions } from '@/hooks/useTripPositions'
import { useSelection } from '@/hooks/useSelection'
import { useBundle } from '@/hooks/useBundle'
import { routeAhead, hhmm, type RouteAhead, type Bundle } from '@/lib/bundle'
import { nowSeconds } from '@sendai/core'
import type { TripPosition } from '@sendai/types'

/** 東北大の各キャンパスと地下鉄の乗り継ぎ点が収まる初期表示 */
const CENTER: [number, number] = [38.2560, 140.8600]
const ZOOM = 14

/**
 * 仙台市の外周（西は秋保・二口の県境、東は蒲生／荒浜の海岸、北は泉ヶ岳、南は太白区南端）。
 * これ以上引けないズーム下限を、この範囲が画面に収まる倍率から算出する。
 */
const CITY_BOUNDS = latLngBounds([38.12, 140.49], [38.46, 141.07])

/** 0.25 刻みのズーム。市域ぴったりの倍率を下限にできるよう整数スナップを外す */
const ZOOM_SNAP = 0.25

/** 停留所名のラベルを出すズーム。これ未満は点だけにして地図を潰さない */
const LABEL_ZOOM = 14

/** 停留所アイコンを出す地下鉄駅（キャンパスからの乗り継ぎ点） */
const SUBWAY_STOP_CODES = ['T02', 'T03'] // 青葉山 / 川内

const PURPLE = '#5B2A86'
const HIGHLIGHT = '#E8590C'

/** 透過率 10%（＝不透明度 0.9）。下地の地図がうっすら透ける程度に留める */
const OPACITY = 0.9
/** 地下鉄の線の太さ。キャンパスバスはこの 1.5 倍で描いて主役にする */
const SUBWAY_WEIGHT = 3
const CAMPUS_WEIGHT = SUBWAY_WEIGHT * 1.5

/**
 * ズーム下限を「仙台市全域が収まる倍率」に固定する。
 * 画面サイズで必要な倍率が変わるので、リサイズのたびに引き直す。
 */
function CityZoomLimit() {
  const map = useMap()
  useEffect(() => {
    const apply = () => {
      const fit = map.getBoundsZoom(CITY_BOUNDS, false)
      const min = Math.floor(fit / ZOOM_SNAP) * ZOOM_SNAP
      map.setMinZoom(min)
      if (map.getZoom() < min) map.setZoom(min)
    }
    apply()
    map.on('resize', apply)
    return () => { map.off('resize', apply) }
  }, [map])
  return null
}

/** 現在のズームを親へ持ち上げる（停留所ラベルの出し分けに使う） */
function ZoomWatcher({ onChange }: { onChange: (z: number) => void }) {
  const map = useMapEvents({ zoomend: () => onChange(map.getZoom()) })
  useEffect(() => { onChange(map.getZoom()) }, [map, onChange])
  return null
}

/** HTML 特殊文字のエスケープ */
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 走行インスタンスの一意キー。便名は系統-方向-便番号で一意 */
function keyOf(trip: TripPosition): string {
  return `${trip.tripNo}-${trip.serviceDayOffset ?? 0}`
}

/** 車両アイコンの丸に出す行先。丸に収まるよう先頭2文字（八木山動物公園 → 八木） */
function markerLabel(trip: TripPosition): string {
  const dest = trip.destination?.trim()
  if (!dest) return trip.tripNo.slice(0, 3)
  return dest.length <= 2 ? dest : dest.slice(0, 2)
}

/** 車両アイコンの一辺。丸＋進行方向の三角がこの中に収まる */
const ICON_D = 38
/** 進行方向の三角。丸から明確にはみ出す大きさにして、向きが一目で分かるようにする */
const ARROW_HALF_W = 10
const ARROW_H = 17
/** 段積みの縦シフト量 */
const STACK_DY = ICON_D

/**
 * 車両アイコン。GPS の現在地表示のように**尖った先端が進行方向**を向く丸＋三角。
 * 行先ラベルは回すと読めないので、向きを示す層だけを heading ぶん回転させ、
 * 文字は水平のまま重ねる。
 */
function createVehicleIcon(trip: TripPosition, color: string, selected: boolean, stackIndex = 0) {
  const heading = trip.heading ?? 0
  const dy = stackIndex * STACK_DY
  const ring = selected ? HIGHLIGHT : '#ffffff'
  const r = ICON_D / 2

  const pointer = `
    <svg width="${ICON_D}" height="${ICON_D}" viewBox="0 0 ${ICON_D} ${ICON_D}"
         style="position:absolute;inset:0;transform:rotate(${heading}deg)">
      <polygon points="${r},0 ${r - ARROW_HALF_W},${ARROW_H} ${r + ARROW_HALF_W},${ARROW_H}"
               fill="${color}" fill-opacity="${OPACITY}"/>
      <circle cx="${r}" cy="${r + 2}" r="${r - 5}" fill="${color}" fill-opacity="${OPACITY}"
              stroke="${ring}" stroke-width="${selected ? 3 : 2}"/>
    </svg>`

  const label = `
    <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
                padding-top:4px;color:#fff;font:700 11px/1.1 sans-serif;pointer-events:none">
      ${esc(markerLabel(trip))}
    </div>`

  const connector = dy > 0
    ? `<div style="position:absolute;left:${r - 0.5}px;bottom:100%;width:1px;height:${dy}px;background:${color};opacity:.5"></div>`
    : ''

  return divIcon({
    html: `<div style="position:relative;width:${ICON_D}px;height:${ICON_D}px;
             filter:drop-shadow(0 1px 2px rgba(0,0,0,.3))">${pointer}${label}${connector}</div>`,
    className: '',
    iconSize: [ICON_D, ICON_D],
    iconAnchor: [r, r - dy],
  })
}

/**
 * 停留所アイコン。停留所名は**ピン方式**（下に尖った尻尾があり、その先端が実際の位置）。
 * 選択中の便がそこに停まるときは、ピンの上に**吹き出し**を足して到着時刻を出す。
 *
 *   [ 16:52 ]  ← ハイライト時だけ
 *   [ 工学部中央 ]
 *        ▼
 *        ● 実際の停留所位置
 */
function createStopIcon(name: string, withLabel: boolean, highlighted: boolean, time?: string) {
  const border = highlighted ? HIGHLIGHT : PURPLE
  if (!withLabel) {
    return divIcon({
      html: `<div style="width:10px;height:10px;border-radius:50%;background:#fff;border:2px solid ${border};opacity:${OPACITY}"></div>`,
      className: '', iconSize: [10, 10], iconAnchor: [5, 5],
    })
  }

  const box = (text: string, fg: string, bg: string, bd: string, mono: boolean) => `
    <div style="background:${bg};border:2px solid ${bd};border-radius:8px;
                padding:1px 7px;white-space:nowrap;color:${fg};
                font:700 11px/1.4 ${mono ? 'monospace' : 'sans-serif'};
                box-shadow:0 1px 3px rgba(0,0,0,.25)">${esc(text)}</div>`

  // 吹き出し（時刻）→ 名前のピン → 尻尾 → 実位置の点、を縦に積む
  const timeBox = time ? `${box(time, '#fff', HIGHLIGHT, HIGHLIGHT, true)}
    <div style="width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;
                border-top:5px solid ${HIGHLIGHT};margin-bottom:1px"></div>` : ''

  const tail = `
    <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;
                border-top:7px solid ${border}"></div>
    <div style="width:7px;height:7px;border-radius:50%;background:${border};
                border:2px solid #fff;margin-top:-2px"></div>`

  return divIcon({
    html: `<div style="display:flex;flex-direction:column;align-items:center;
                       transform:translate(-50%,-100%);opacity:${OPACITY}">
        ${timeBox}${box(name, border, '#fff', border, false)}${tail}
      </div>`,
    className: '', iconSize: [0, 0], iconAnchor: [0, 0],
  })
}

/**
 * 同一地点に重なる車両ピンへ縦シフトの段数を割り当てる。
 * 緯度経度を約 0.0005 度（≒40〜55m）の格子に丸めてバケット化し、安定順に 0,1,2… を振る。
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
    list.sort((a, b) => keyOf(a).localeCompare(keyOf(b)))
    list.forEach((t, i) => out.set(keyOf(t), i))
  }
  return out
}

/** キャンパスバスの路線か（線を太くする対象） */
function isCampusLine(lineCode: string | null): boolean {
  return !!lineCode?.startsWith('CB-')
}

/**
 * 常に地図へ出す停留所。キャンパスバスの全停留所と、乗り継ぎになる地下鉄の青葉山駅・川内駅だけ。
 * それ以外の地下鉄駅は数が多く地図を埋めるので、**便を選んでハイライトしたときだけ**出す。
 */
function alwaysVisibleStops(b: Bundle | null) {
  if (!b) return []
  const campusLineIds = new Set(
    b.lines.filter((l) => isCampusLine(l.lineCode)).map((l) => l.lineId),
  )
  return b.stops.filter(
    (s) => s.lineIds.some((id) => campusLineIds.has(id)) || SUBWAY_STOP_CODES.includes(s.stopCode),
  )
}

export default function MapClient() {
  const { positions, loading, error, lastUpdated } = useTripPositions()
  const { bundle } = useBundle()
  const { selectedTrip, selectTrip, selectedStopCode, selectStop } = useSelection()
  const [showLines, setShowLines] = useState(true)
  const [zoom, setZoom] = useState(ZOOM)

  const lineColor = useMemo(
    () => new Map((bundle?.lines ?? []).map((l) => [l.lineId, l.lineColor ?? PURPLE])),
    [bundle],
  )
  const baseStops = useMemo(() => alwaysVisibleStops(bundle), [bundle])
  const activeTrips = positions.filter((p) => p.lat != null && p.lon != null)

  // 選択中の便の「これから走る区間」。位置が動くたびに引き直す
  const ahead: RouteAhead | null = useMemo(() => {
    if (!bundle || !selectedTrip) return null
    return routeAhead(bundle, selectedTrip.tripId, selectedTrip.serviceDayOffset, nowSeconds())
    // lastUpdated は在線ポーリングのたびに変わる（＝再計算のトリガ）
  }, [bundle, selectedTrip, lastUpdated])

  // 選択中の便がこれから停まる停留所（stop_code → 到着時刻など）
  const aheadByCode = useMemo(
    () => new Map((ahead?.stops ?? []).map((s) => [s.stopCode, s])),
    [ahead],
  )

  // 常時表示ぶんに、ハイライト中の便が停まる停留所（＝ふだん出さない地下鉄駅）を足す
  const stops = useMemo(() => {
    const baseCodes = new Set(baseStops.map((s) => s.stopCode))
    const extra = (bundle?.stops ?? []).filter(
      (s) => aheadByCode.has(s.stopCode) && !baseCodes.has(s.stopCode),
    )
    return [...baseStops, ...extra]
  }, [baseStops, bundle, aheadByCode])

  const showLabels = zoom >= LABEL_ZOOM
  const stacks = stackIndices(activeTrips)

  return (
    <Box sx={{ position: 'absolute', inset: 0 }}>
      <MapContainer
        center={CENTER}
        zoom={ZOOM}
        zoomSnap={ZOOM_SNAP}
        style={{ width: '100%', height: '100%' }}
        zoomControl={false}
      >
        <CityZoomLimit />
        <ZoomWatcher onChange={setZoom} />

        {/* 地理院タイル（淡色）をグレースケールにして下地にする。
            路線・車両・停留所の色だけが立つようにするため（globals.css の .basemap-gray） */}
        <TileLayer
          className="basemap-gray"
          url="https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png"
          attribution='<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a> | 路線・停留所: <a href="https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_example.html">仙台市オープンデータ</a> (<a href="https://creativecommons.org/licenses/by/4.0/deed.ja">CC BY 4.0</a>) / 東北大学'
          maxZoom={18}
        />

        {showLines && (bundle?.lines ?? []).map((l) => (
          <Polyline
            key={l.lineId}
            positions={l.coords}
            pathOptions={{
              color: l.lineColor ?? PURPLE,
              // 便を選んでいる間は細くして主従を付ける。透過率は変えない（10%のまま）
              weight: (isCampusLine(l.lineCode) ? CAMPUS_WEIGHT : SUBWAY_WEIGHT) * (selectedTrip ? 0.6 : 1),
              opacity: OPACITY,
            }}
          />
        ))}

        {/* 選択した便がこれから走る区間 */}
        {ahead && ahead.coords.length > 1 && (
          <Polyline
            positions={ahead.coords}
            pathOptions={{ color: HIGHLIGHT, weight: 6, opacity: OPACITY }}
          />
        )}

        {/* 停留所。選択中の便がこれから停まるところは時刻付きで強調する */}
        {stops.map((s) => {
          const hit = aheadByCode.get(s.stopCode)
          return (
            <Marker
              key={s.stopCode}
              position={[s.lat, s.lon]}
              zIndexOffset={hit ? 500 : 0}
              icon={createStopIcon(
                s.stopName,
                showLabels || !!hit,
                !!hit || s.stopCode === selectedStopCode,
                hit?.time,
              )}
              eventHandlers={{ click: () => selectStop(s.stopCode) }}
            />
          )
        })}

        {activeTrips.map((trip) => (
          <Marker
            key={keyOf(trip)}
            position={[trip.lat!, trip.lon!]}
            zIndexOffset={1000}
            icon={createVehicleIcon(
              trip,
              (trip.lineId != null ? lineColor.get(trip.lineId) : undefined) ?? PURPLE,
              selectedTrip?.tripNo === trip.tripNo,
              stacks.get(keyOf(trip)) ?? 0,
            )}
            eventHandlers={{
              click: () => selectTrip(
                selectedTrip?.tripNo === trip.tripNo
                  ? null
                  : {
                      tripId: trip.tripId,
                      tripNo: trip.tripNo,
                      serviceDayOffset: trip.serviceDayOffset ?? 0,
                    },
              ),
            }}
          />
        ))}
      </MapContainer>

      {/* 状態表示（ラベルと値のみ） */}
      <Box
        sx={{
          position: 'absolute', top: 8, left: 8, zIndex: 1000,
          display: 'flex', gap: 0.5, alignItems: 'center', flexWrap: 'wrap',
          px: 0.75, py: 0.5, borderRadius: 1.5,
          bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider',
          boxShadow: 2,
        }}
      >
        <Chip size="small" color="primary" label={`${activeTrips.length} 便`} sx={{ fontFamily: 'monospace' }} />
        {loading && <Chip size="small" label="読み込み中" />}
        {error && <Chip size="small" color="error" label={error} />}
        {lastUpdated && (
          <Chip size="small" variant="outlined" sx={{ fontFamily: 'monospace' }}
            label={lastUpdated.toLocaleTimeString('ja-JP', { hour12: false, hour: '2-digit', minute: '2-digit' })} />
        )}
        <Chip
          size="small"
          variant={showLines ? 'filled' : 'outlined'}
          color={showLines ? 'primary' : 'default'}
          label="路線"
          onClick={() => setShowLines((v) => !v)}
          sx={{ cursor: 'pointer' }}
        />
        {selectedTrip && (
          <Chip
            size="small"
            label={`${selectedTrip.tripNo} の経路`}
            onDelete={() => selectTrip(null)}
            sx={{ bgcolor: HIGHLIGHT, color: '#fff', '& .MuiChip-deleteIcon': { color: '#fff' } }}
          />
        )}
      </Box>
    </Box>
  )
}
