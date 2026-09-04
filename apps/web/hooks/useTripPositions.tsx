'use client'
import { createContext, useContext, useEffect, useState, useCallback } from 'react'
import type { TripPosition } from '@sendai/types'

const POLL_INTERVAL_MS = 10_000

interface TripPositionsState {
  positions: TripPosition[]
  loading: boolean
  error: string | null
  lastUpdated: Date | null
  refresh: () => Promise<void>
}

const TripPositionsContext = createContext<TripPositionsState | null>(null)

// ポーリング本体。Provider 内で1インスタンスだけ動かす
function usePolling(): TripPositionsState {
  const [positions, setPositions] = useState<TripPosition[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)

  const fetch_ = useCallback(async () => {
    try {
      const res = await fetch('/api/trips/positions')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = await res.json()
      if (json.ok) {
        setPositions(json.data)
        setLastUpdated(new Date())
        setError(null)
      } else {
        // error は {name, message} の統一形式（@sendai/types ApiErrorInfo）
        setError(json.error?.message ?? 'Unknown error')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Fetch error')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetch_()
    const id = setInterval(fetch_, POLL_INTERVAL_MS)
    return () => clearInterval(id)
  }, [fetch_])

  return { positions, loading, error, lastUpdated, refresh: fetch_ }
}

/**
 * 在線ポーリングの共有 Provider。
 * MapClient と SidePanel が個別にポーリングすると同一 API を2重取得するため、
 * ページ最上位で1つだけ張り、子は useTripPositions() で共有 state を読む。
 */
export function TripPositionsProvider({ children }: { children: React.ReactNode }) {
  const state = usePolling()
  return <TripPositionsContext.Provider value={state}>{children}</TripPositionsContext.Provider>
}

export function useTripPositions(): TripPositionsState {
  const ctx = useContext(TripPositionsContext)
  if (!ctx) {
    throw new Error('useTripPositions は TripPositionsProvider 配下で使用してください')
  }
  return ctx
}
