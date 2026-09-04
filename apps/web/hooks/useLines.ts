'use client'
import { useEffect, useState, useCallback } from 'react'
import type { Line } from '@sendai/types'

export function useLines() {
  const [lines, setLines] = useState<Line[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // 再取得可能にする（路線作成後などにページ全体を reload せず一覧だけ更新する）
  const refresh = useCallback(() => {
    setLoading(true)
    return fetch('/api/lines')
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) setLines(j.data)
        else setError(j.error?.message ?? 'error')
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { refresh() }, [refresh])

  return { lines, loading, error, refresh }
}
