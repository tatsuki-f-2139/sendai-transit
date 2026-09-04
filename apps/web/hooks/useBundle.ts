'use client'
import { useEffect, useState } from 'react'
import { loadBundle, type Bundle } from '@/lib/bundle'

/** 静的バンドル（路線・停留所・時刻表）を読む。読み込みは1回だけで以後は使い回す */
export function useBundle(): { bundle: Bundle | null; loading: boolean; error: string | null } {
  const [bundle, setBundle] = useState<Bundle | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    loadBundle()
      .then((b) => { if (alive) setBundle(b) })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : '読み込みに失敗しました') })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [])

  return { bundle, loading, error }
}
