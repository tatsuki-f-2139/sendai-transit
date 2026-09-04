'use client'
import dynamic from 'next/dynamic'

// Leaflet は SSR 非対応のため dynamic import + ssr: false
const MapClient = dynamic(() => import('./MapClient'), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 flex items-center justify-center bg-gray-900">
      <span className="text-gray-500 animate-pulse">地図を読み込み中...</span>
    </div>
  ),
})

export function MapView() {
  // absolute inset-0 で親 (relative) いっぱいに広げる
  return (
    <div className="absolute inset-0">
      <MapClient />
    </div>
  )
}
