import Box from '@mui/material/Box'
import { Topbar } from '@/components/Topbar'
import { SidePanel } from '@/components/SidePanel'
import { MapView } from '@/components/Map/MapView'
import { TripPositionsProvider } from '@/hooks/useTripPositions'
import { SelectionProvider } from '@/hooks/useSelection'

export default function Home() {
  return (
    // TripPositionsProvider: 地図と右パネルで在線計算を共有する（2重計算の防止）
    // SelectionProvider: 地図で選んだ便・停留所を右パネルへ渡す
    <TripPositionsProvider>
      <SelectionProvider>
        {/* モバイルのアドレスバー可変分を含めて可視領域=100%に収める（100vh はツールバー分を
            含まず溢れるため dvh を使う。未対応ブラウザは 100vh にフォールバック） */}
        <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh', '@supports (height: 100dvh)': { height: '100dvh' }, overflow: 'hidden' }}>
          <Topbar />
          <Box sx={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
            <Box component="main" sx={{ flex: 1, position: 'relative' }}>
              <MapView />
            </Box>
            <SidePanel />
          </Box>
        </Box>
      </SelectionProvider>
    </TripPositionsProvider>
  )
}
