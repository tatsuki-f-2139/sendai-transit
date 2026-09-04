'use client'
import { useEffect, useState } from 'react'

export interface LineShapeData {
  lineId: number
  coords: [number, number][]  // [lat, lon][]
  color?: string
}

/**
 * 全路線の線形を一括取得する。
 * 従来は路線ごとに /api/lines/:id/shape を N 回 fetch し数千点の GeoJSON を
 * クライアントでパースしていたが、/api/lines/shapes 1回でサーバー側の
 * 間引き済み座標（[lat, lon][]）を受け取る。
 * @param lineIds 表示対象の路線 ID（空なら何も取得しない）
 */
export function useLineShapes(lineIds: number[]) {
  const [shapes, setShapes] = useState<LineShapeData[]>([])
  const [loading, setLoading] = useState(false)

  const idsKey = lineIds.join(',')

  useEffect(() => {
    if (!idsKey) return
    let cancelled = false
    setLoading(true)

    fetch('/api/lines/shapes')
      .then((r) => r.json())
      .then((j) => {
        if (cancelled) return
        if (j.ok && Array.isArray(j.data)) {
          const wanted = new Set(idsKey.split(',').map(Number))
          setShapes((j.data as LineShapeData[]).filter((s) => wanted.has(s.lineId)))
        }
      })
      .catch(() => { /* 地図は線形なしでも動作するため通知しない */ })
      .finally(() => { if (!cancelled) setLoading(false) })

    return () => { cancelled = true }
  }, [idsKey])

  return { shapes, loading }
}
