'use client'
import { useEffect, useState, useCallback } from 'react'
import type { Line } from '@sendai/types'

/**
 * 路線一覧を **API から** 取る（エディタ専用）。
 * 公開地図は静的バンドルを読む useLines を使う。エディタは DB の line_id で
 * 更新を投げるので、バンドルの通し番号ではなく実 ID が要る。
 */
export function useApiLines() {
  const [lines, setLines] = useState<Line[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(() => {
    setLoading(true)
    return fetch('/api/lines')
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) { setLines(j.data); setError(null) }
        else setError(j.error?.message ?? '取得に失敗しました')
      })
      .catch((e) => setError(e instanceof Error ? e.message : '取得に失敗しました'))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { refresh() }, [refresh])

  return { lines, loading, error, refresh }
}
