'use client'
import { useEffect, useState } from 'react'

export interface ApiLineShape {
  lineId: number
  coords: [number, number][]
}

/**
 * 路線ポリラインを **API から** 取る（エディタ専用）。
 * 公開地図は静的バンドルを読む useLineShapes を使う。
 * エディタは編集中の生の線形（簡約前）が要るのでサーバから引く。
 */
export function useApiLineShapes(lineIds: number[]): { shapes: ApiLineShape[]; loading: boolean } {
  const [shapes, setShapes] = useState<ApiLineShape[]>([])
  const [loading, setLoading] = useState(true)
  const key = lineIds.join(',')

  useEffect(() => {
    let alive = true
    if (!key) { setShapes([]); setLoading(false); return }
    setLoading(true)
    fetch('/api/lines/shapes')
      .then((r) => r.json())
      .then((j) => {
        if (!alive || !j.ok) return
        const want = new Set(key.split(',').map(Number))
        setShapes((j.data as ApiLineShape[]).filter((s) => want.has(s.lineId)))
      })
      .catch(() => { /* エディタ側で線が出ないだけ。保存操作は別途エラーを出す */ })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [key])

  return { shapes, loading }
}
