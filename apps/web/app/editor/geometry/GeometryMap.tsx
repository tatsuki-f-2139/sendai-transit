'use client'
import { MapContainer, TileLayer, Polyline, CircleMarker, Tooltip, Popup, useMapEvents, useMap } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline'
import { useApiLineShapes } from '@/hooks/useApiLineShapes'
import { useEffect, useState } from 'react'
import type { VertexRef } from './vertexRef'
import { formatVertexRef } from './vertexRef'

interface Props {
  lineId: number | null
  previewCoords: [number, number][]
  /** previewCoords と同じ並びの、元 GeoJSON 上の位置。空なら頂点番号を表示しない */
  previewRefs?: VertexRef[]
  /** 頂点の削除。未指定なら削除ボタンを出さない（編集対象のテキストが無い場合） */
  onDeleteVertex?: (ref: VertexRef, lonLat: [number, number]) => void
}

// 2点間の距離(m)。頂点の近さ比較と乖離表示に使う。
function distanceM(a: [number, number], b: [number, number]): number {
  const R = 6371000
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b[0] - a[0])
  const dLon = toRad(b[1] - a[1])
  const lat1 = toRad(a[0])
  const lat2 = toRad(b[0])
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

interface ClickHit {
  clicked: [number, number]
  nearest?: { coord: [number, number]; ref: VertexRef; distM: number }
}

// MapContainer の center はマウント時にしか効かないため、表示座標が変わっても
// 地図が動かず線形が画面外のままになる。座標が入れ替わったら全体が収まるよう合わせる。
function FitBounds({ coords }: { coords: [number, number][] }) {
  const map = useMap()
  // 座標列の同一性は端点と点数で十分に判定できる（全点比較は数千点で無駄）
  const key = coords.length > 0
    ? `${coords.length}:${coords[0]}:${coords[coords.length - 1]}`
    : ''

  useEffect(() => {
    if (coords.length === 0) return
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity
    for (const [lat, lon] of coords) {
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
      if (lon < minLon) minLon = lon
      if (lon > maxLon) maxLon = lon
    }
    map.fitBounds([[minLat, minLon], [maxLat, maxLon]], { padding: [24, 24] })
    // key で線形の切り替わりだけに反応させる（coords 参照は毎レンダー変わるため除外）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, map])

  return null
}

// 地図クリックで座標を表示する。頂点番号は「プレビュー中（＝テキストの全点）」のときのみ。
// 既存線形(青)は /api/lines/shapes の間引き済み座標なので番号が元データと一致しない。
function ClickProbe({
  coords,
  refs,
  onHit,
}: {
  coords: [number, number][]
  refs: VertexRef[]
  onHit: (hit: ClickHit) => void
}) {
  useMapEvents({
    click(e) {
      const clicked: [number, number] = [e.latlng.lat, e.latlng.lng]
      if (coords.length === 0 || refs.length !== coords.length) {
        onHit({ clicked })
        return
      }
      let best = 0
      let bestD = Infinity
      for (let i = 0; i < coords.length; i++) {
        const d = distanceM(clicked, coords[i])
        if (d < bestD) {
          bestD = d
          best = i
        }
      }
      onHit({ clicked, nearest: { coord: coords[best], ref: refs[best], distM: bestD } })
    },
  })
  return null
}

export default function GeometryMap({ lineId, previewCoords, previewRefs = [], onDeleteVertex }: Props) {
  const { shapes } = useApiLineShapes(lineId ? [lineId] : [])
  const existingCoords = shapes[0]?.coords ?? []

  const [hit, setHit] = useState<ClickHit | null>(null)

  // 表示する座標を決定（プレビュー優先、なければ既存）
  const displayCoords = previewCoords.length > 0 ? previewCoords : existingCoords

  // 中心座標を計算
  const center: [number, number] = displayCoords.length > 0
    ? displayCoords[Math.floor(displayCoords.length / 2)]
    : [36.5, 137.6]

  return (
    <Box sx={{ height: 450, borderRadius: 1, overflow: 'hidden', border: '1px solid', borderColor: 'divider' }}>
      <MapContainer center={center} zoom={8} style={{ width: '100%', height: '100%' }}>
        <TileLayer
          url="https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png"
          attribution='<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a> | 路線データ &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        />

        {/* 既存の線形（青） */}
        {existingCoords.length > 0 && previewCoords.length === 0 && (
          <Polyline positions={existingCoords} color="#3b82f6" weight={4} />
        )}

        {/* プレビュー線形（緑）*/}
        {previewCoords.length > 0 && (
          <>
            <Polyline positions={previewCoords} color="#22c55e" weight={4} />
            {/* 始点・終点マーカー */}
            <CircleMarker center={previewCoords[0]} radius={6} color="#22c55e" fillColor="#fff" fillOpacity={1}>
              <Tooltip permanent>起点</Tooltip>
            </CircleMarker>
            <CircleMarker center={previewCoords[previewCoords.length - 1]} radius={6} color="#f59e0b" fillColor="#fff" fillOpacity={1}>
              <Tooltip permanent>終点</Tooltip>
            </CircleMarker>
          </>
        )}

        {/* 選択・プレビューした線形に地図を合わせる */}
        <FitBounds coords={displayCoords} />

        {/* クリック地点の座標表示（頂点番号はプレビュー中のみ） */}
        <ClickProbe coords={previewCoords} refs={previewRefs} onHit={setHit} />

        {hit?.nearest && (
          <CircleMarker
            center={hit.nearest.coord}
            radius={7}
            color="#ef4444"
            weight={3}
            fillColor="#ef4444"
            fillOpacity={0.4}
          />
        )}

        {hit && (
          <Popup position={hit.clicked} eventHandlers={{ remove: () => setHit(null) }}>
            <div style={{ fontFamily: 'monospace', fontSize: 12, lineHeight: 1.7 }}>
              <div>
                <strong>クリック地点</strong>
                <br />
                lat {hit.clicked[0].toFixed(6)} / lon {hit.clicked[1].toFixed(6)}
              </div>
              {hit.nearest ? (
                <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid #ddd' }}>
                  <strong>最寄頂点</strong>
                  <br />
                  {formatVertexRef(hit.nearest.ref)}
                  <br />[{hit.nearest.coord[1].toFixed(7)}, {hit.nearest.coord[0].toFixed(7)}]
                  <br />
                  <span style={{ color: '#666' }}>クリック地点から {hit.nearest.distM.toFixed(1)} m</span>
                  {onDeleteVertex && (
                    <Box sx={{ mt: 1 }}>
                      <Button
                        size="small"
                        color="error"
                        variant="outlined"
                        startIcon={<DeleteOutlineIcon />}
                        onClick={() => {
                          const { ref, coord } = hit.nearest!
                          // 削除で以降の番号がずれるため、ポップアップは閉じて選択し直させる
                          setHit(null)
                          onDeleteVertex(ref, [coord[1], coord[0]]) // [lat,lon] → GeoJSON の [lon,lat]
                        }}
                      >
                        この頂点を削除
                      </Button>
                    </Box>
                  )}
                </div>
              ) : (
                <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid #ddd', color: '#666' }}>
                  頂点番号は「地図でプレビュー」実行後に表示されます
                  <br />
                  （表示中の既存線形は間引き済みのため番号が一致しません）
                </div>
              )}
            </div>
          </Popup>
        )}
      </MapContainer>
    </Box>
  )
}
