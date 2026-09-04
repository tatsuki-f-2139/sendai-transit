'use client'
import { createContext, useContext, useState, useCallback, useMemo } from 'react'

/** 地図で選択中の便（走行インスタンス） */
export interface SelectedTrip {
  tripId: number
  tripNo: string
  serviceDayOffset: number
}

interface SelectionState {
  /** 選択中の便。これから走る区間と停車地を地図で強調する */
  selectedTrip: SelectedTrip | null
  selectTrip: (t: SelectedTrip | null) => void
  /** 選択中の停留所。右パネルにその停留所の時刻表を出す */
  selectedStopCode: string | null
  selectStop: (code: string | null) => void
  /** 便を選んだときに時刻表タブの検索欄へ入れる便名 */
  focusedTripNo: string | null
}

const SelectionContext = createContext<SelectionState | null>(null)

/**
 * 地図と右パネルで共有する選択状態。
 * 便を選ぶと停留所の選択は外れ、逆も同じ（右パネルの表示が1つに定まるようにする）。
 */
export function SelectionProvider({ children }: { children: React.ReactNode }) {
  const [selectedTrip, setSelectedTrip] = useState<SelectedTrip | null>(null)
  const [selectedStopCode, setSelectedStopCode] = useState<string | null>(null)

  const selectTrip = useCallback((t: SelectedTrip | null) => {
    setSelectedTrip(t)
    if (t) setSelectedStopCode(null)
  }, [])

  const selectStop = useCallback((code: string | null) => {
    setSelectedStopCode(code)
    if (code) setSelectedTrip(null)
  }, [])

  const value = useMemo<SelectionState>(() => ({
    selectedTrip,
    selectTrip,
    selectedStopCode,
    selectStop,
    focusedTripNo: selectedTrip?.tripNo ?? null,
  }), [selectedTrip, selectTrip, selectedStopCode, selectStop])

  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>
}

export function useSelection(): SelectionState {
  const ctx = useContext(SelectionContext)
  if (!ctx) throw new Error('useSelection は SelectionProvider 配下で使用してください')
  return ctx
}
