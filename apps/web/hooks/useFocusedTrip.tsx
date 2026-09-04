'use client'
import { createContext, useContext, useState, useCallback } from 'react'

/**
 * マップで選択（マーカータップ）した便の便名を、右メニュー（時刻照会）へ渡すための共有 state。
 * positions ポーリングとは無関係なので useTripPositions とは分離した軽量 Context にしている。
 */
interface FocusedTripState {
  /** 直近でマップ選択された便名。未選択は null */
  tripNo: string | null
  setFocusedTrip: (tripNo: string | null) => void
}

const FocusedTripContext = createContext<FocusedTripState | null>(null)

export function FocusedTripProvider({ children }: { children: React.ReactNode }) {
  const [tripNo, setTripNo] = useState<string | null>(null)
  const setFocusedTrip = useCallback((no: string | null) => setTripNo(no), [])
  return (
    <FocusedTripContext.Provider value={{ tripNo, setFocusedTrip }}>
      {children}
    </FocusedTripContext.Provider>
  )
}

export function useFocusedTrip(): FocusedTripState {
  const ctx = useContext(FocusedTripContext)
  if (!ctx) throw new Error('useFocusedTrip は FocusedTripProvider 配下で使用してください')
  return ctx
}
