'use client'
import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import type { TripPosition } from '@sendai/types'
import { loadBundle, positionsNow, type Bundle } from '@/lib/bundle'

/** 位置はブラウザで計算するので、サーバへの問い合わせは無い。滑らかに動かすため 1秒 */
const TICK_MS = 1000

interface TripPositionsState {
  positions: TripPosition[]
  loading: boolean
  error: string | null
  lastUpdated: Date | null
  refresh: () => Promise<void>
}

const TripPositionsContext = createContext<TripPositionsState | null>(null)

// 在線計算本体。Provider 内で1インスタンスだけ動かす
function useTicker(): TripPositionsState {
  const [positions, setPositions] = useState<TripPosition[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const bundleRef = useRef<Bundle | null>(null)

  const tick = useCallback(async () => {
    try {
      if (!bundleRef.current) bundleRef.current = await loadBundle()
      setPositions(positionsNow(bundleRef.current))
      setLastUpdated(new Date())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'データの読み込みに失敗しました')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    tick()
    const id = setInterval(tick, TICK_MS)
    return () => clearInterval(id)
  }, [tick])

  return { positions, loading, error, lastUpdated, refresh: tick }
}

/**
 * 在線位置の共有 Provider。
 * MapClient と SidePanel が個別に計算すると同じ処理を2回走らせるため、
 * ページ最上位で1つだけ張り、子は useTripPositions() で共有 state を読む。
 */
export function TripPositionsProvider({ children }: { children: React.ReactNode }) {
  const state = useTicker()
  return <TripPositionsContext.Provider value={state}>{children}</TripPositionsContext.Provider>
}

export function useTripPositions(): TripPositionsState {
  const ctx = useContext(TripPositionsContext)
  if (!ctx) {
    throw new Error('useTripPositions は TripPositionsProvider 配下で使用してください')
  }
  return ctx
}
