'use client'
import { useEffect, useState } from 'react'
import type { Line } from '@sendai/types'
import { loadBundle } from '@/lib/bundle'

/** 路線一覧。静的バンドルから読む（API には問い合わせない） */
export function useLines() {
  const [lines, setLines] = useState<Line[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    loadBundle()
      .then((b) => { if (alive) setLines(b.lines) })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : '読み込みに失敗しました') })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [])

  return { lines, loading, error }
}
