'use client'
import { useEffect, useState } from 'react'
import { loadBundle } from '@/lib/bundle'

export interface LineShapeCoords {
  lineId: number
  coords: [number, number][]
}

/**
 * 路線ポリライン。静的バンドルに簡約済み（5m）の座標が入っているのでそのまま使う。
 * 引数は取らない（全路線ぶんがバンドルに入っている）。
 */
export function useLineShapes(): { shapes: LineShapeCoords[]; loading: boolean } {
  const [shapes, setShapes] = useState<LineShapeCoords[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    loadBundle()
      .then((b) => { if (alive) setShapes(b.lines.map((l) => ({ lineId: l.lineId, coords: l.coords }))) })
      .catch(() => { /* 失敗時は線を描かない。便の表示は useTripPositions 側でエラーを出す */ })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [])

  return { shapes, loading }
}
