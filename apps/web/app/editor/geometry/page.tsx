'use client'
import { useState, useCallback, useEffect } from 'react'
import dynamic from 'next/dynamic'
import Box from '@mui/material/Box'
import Typography from '@mui/material/Typography'
import TextField from '@mui/material/TextField'
import Button from '@mui/material/Button'
import Select from '@mui/material/Select'
import MenuItem from '@mui/material/MenuItem'
import FormControl from '@mui/material/FormControl'
import InputLabel from '@mui/material/InputLabel'
import Alert from '@mui/material/Alert'
import CircularProgress from '@mui/material/CircularProgress'
import Chip from '@mui/material/Chip'
import Divider from '@mui/material/Divider'
import Tabs from '@mui/material/Tabs'
import Tab from '@mui/material/Tab'
import DownloadIcon from '@mui/icons-material/Download'
import MapIcon from '@mui/icons-material/Map'
import MyLocationIcon from '@mui/icons-material/MyLocation'
import RefreshIcon from '@mui/icons-material/Refresh'
import { useApiLines as useLines } from '@/hooks/useApiLines'
import type { VertexRef } from './vertexRef'
import { extractGeometry, flattenGeometry, formatVertexRef, deleteVertex } from './vertexRef'

// DB に保存済みの線形メタ情報（GET /api/lines/:id/shape?raw=1）
interface RawShapeMeta {
  geometryType: string | null
  coordinatesCount: number | null
  sourceUrl: string | null
  updatedAt: string | null
  byteLength: number
}

const TAB_URL = 0
const TAB_PASTE = 1
const TAB_RAW = 2

// 編集の重さを警告するしきい値
const LARGE_GEOJSON_BYTES = 1024 * 1024

const GeometryMap = dynamic(() => import('./GeometryMap'), {
  ssr: false,
  loading: () => (
    <Box sx={{ height: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'background.paper', borderRadius: 1 }}>
      <CircularProgress size={24} />
    </Box>
  ),
})

export default function GeometryEditorPage() {
  const { lines } = useLines()
  const [selectedLine, setSelectedLine] = useState('')
  const [inputTab, setInputTab] = useState(TAB_URL)

  // URL 入力
  const [geoUrl, setGeoUrl] = useState('')
  // 直接貼り付け
  const [geoText, setGeoText] = useState('')
  // DB の元データ
  const [rawText, setRawText] = useState('')
  const [rawMeta, setRawMeta] = useState<RawShapeMeta | null>(null)
  const [rawMissing, setRawMissing] = useState(false)
  const [loadingRaw, setLoadingRaw] = useState(false)

  const [previewCoords, setPreviewCoords] = useState<[number, number][]>([])
  const [previewRefs, setPreviewRefs] = useState<VertexRef[]>([])
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [saving, setSaving] = useState(false)
  const [snapping, setSnapping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [importResult, setImportResult] = useState<{
    coordinatesCount: number
    geometryType: string
    spatialConverted: boolean
  } | null>(null)

  // DB に保存済みの線形を「保存されたままの文字列」で読み込む
  const loadRaw = useCallback(async (lineId: string) => {
    if (!lineId) return
    setLoadingRaw(true)
    setError(null)
    setRawMissing(false)
    try {
      const res = await fetch(`/api/lines/${lineId}/shape?raw=1`)
      if (res.status === 404) {
        setRawText('')
        setRawMeta(null)
        setRawMissing(true)
        return
      }
      const j = await res.json()
      if (j.ok) {
        setRawText(j.data.geometryJson ?? '')
        setRawMeta({
          geometryType: j.data.geometryType,
          coordinatesCount: j.data.coordinatesCount,
          sourceUrl: j.data.sourceUrl,
          updatedAt: j.data.updatedAt,
          byteLength: j.data.byteLength,
        })
      } else {
        setError(j.error?.message ?? '元データの取得に失敗しました')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '元データの取得に失敗しました')
    } finally {
      setLoadingRaw(false)
    }
  }, [])

  // 元データタブを開いている間は、路線を切り替えたら自動で読み直す
  useEffect(() => {
    if (inputTab === TAB_RAW && selectedLine) loadRaw(selectedLine)
  }, [inputTab, selectedLine, loadRaw])

  // ブラウザ側プレビュー（URLを直接fetchしてGeoJSONを解析）
  const loadPreview = async () => {
    setLoadingPreview(true)
    setError(null)
    try {
      let geo: Record<string, unknown>
      if (inputTab === TAB_URL) {
        const res = await fetch(geoUrl)
        geo = await res.json()
      } else {
        geo = JSON.parse(inputTab === TAB_RAW ? rawText : geoText)
      }

      // 平坦化しつつ、元 GeoJSON 上の位置（seg / i）を並行して持つ。
      // 地図クリック時に「テキストのどこを直すか」を示すために使う。
      const { coords, refs } = flattenGeometry(extractGeometry(geo))

      setPreviewCoords(coords)
      setPreviewRefs(refs)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'パース失敗')
    } finally {
      setLoadingPreview(false)
    }
  }

  // 地図で選択した頂点をテキストから削除する。
  // URL タブは編集対象のテキストが無いため対象外（呼び出し側で無効化）。
  const removeVertex = (ref: VertexRef, lonLat: [number, number]) => {
    const editable = inputTab === TAB_RAW || inputTab === TAB_PASTE
    if (!editable) return
    setError(null)
    setSuccess(null)

    const text = inputTab === TAB_RAW ? rawText : geoText
    let geo: Record<string, unknown>
    try {
      geo = JSON.parse(text)
    } catch {
      setError('テキストが有効な JSON ではないため削除できません')
      return
    }

    const res = deleteVertex(geo, ref, lonLat)
    if (!res.ok) {
      setError(res.message)
      return
    }

    // ラッパ・properties を保つため geometry 単体ではなく全体を書き戻す
    const nextText = JSON.stringify(res.geo)
    if (inputTab === TAB_RAW) setRawText(nextText)
    else setGeoText(nextText)

    // 削除で以降の index がずれるため、プレビューも作り直す
    const { coords, refs } = flattenGeometry(extractGeometry(res.geo))
    setPreviewCoords(coords)
    setPreviewRefs(refs)
    setSuccess(`${formatVertexRef(ref)} を削除しました（残り ${coords.length} 点）。DB に保存すると反映されます`)
  }

  // API 経由でインポート（URLの場合はサーバーサイドfetch）
  const importGeometry = async () => {
    if (!selectedLine) return
    setSaving(true)
    setError(null)
    setSuccess(null)
    setImportResult(null)
    try {
      const body = inputTab === TAB_URL
        ? { url: geoUrl }
        : { geojson: inputTab === TAB_RAW ? rawText : geoText }

      const res = await fetch(`/api/lines/${selectedLine}/shape`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const j = await res.json()
      if (j.ok) {
        setImportResult(j.data)
        setSuccess(`インポート完了 — ${j.data.geometryType} / ${j.data.coordinatesCount} 座標点`)
        // 保存後の DB の状態（座標点数・更新日時）をメタ表示に反映する
        if (inputTab === TAB_RAW) await loadRaw(selectedLine)
      } else {
        setError(j.error?.message ?? 'インポートに失敗しました')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'error')
    } finally {
      setSaving(false)
    }
  }

  // インポート後に駅スナップも実行
  const snapAfterImport = async () => {
    if (!selectedLine) return
    setSnapping(true)
    try {
      const res = await fetch(`/api/lines/${selectedLine}/snap-stops`, { method: 'POST' })
      const j = await res.json()
      if (j.ok) {
        setSuccess(
          `スナップ完了 — ${j.data.snapped}駅 / 未設定: ${j.data.notSnapped}駅 / 最大乖離: ${
            j.data.maxDistanceM ? Number(j.data.maxDistanceM).toFixed(0) + 'm' : '—'
          }`,
        )
      } else {
        setError(j.error?.message ?? 'スナップ失敗')
      }
    } finally {
      setSnapping(false)
    }
  }

  // 現在のタブの入力内容（プレビュー・保存ボタンの活性判定に使う）
  const currentInput = inputTab === TAB_URL ? geoUrl : inputTab === TAB_RAW ? rawText : geoText
  const hasInput = !!currentInput.trim()
  const canImport = !!selectedLine && hasInput

  return (
    <Box>
      <Typography variant="h6" fontWeight={700} mb={2}>線形エディタ</Typography>

      {/* 路線選択 */}
      <FormControl size="small" sx={{ minWidth: 240, mb: 2 }}>
        <InputLabel>路線を選択</InputLabel>
        <Select value={selectedLine} label="路線を選択"
          onChange={(e) => { setSelectedLine(e.target.value); setImportResult(null) }}
        >
          {lines.map((l) => (
            <MenuItem key={l.lineId} value={String(l.lineId)}>{l.lineName}</MenuItem>
          ))}
        </Select>
      </FormControl>

      <Divider sx={{ my: 2 }} />

      {/* 入力方法タブ */}
      <Tabs value={inputTab} onChange={(_, v) => setInputTab(v)} sx={{ mb: 2 }}>
        <Tab label="URL からインポート" />
        <Tab label="GeoJSON を直接貼り付け" />
        <Tab label="DB の元データを編集" />
      </Tabs>

      {inputTab === TAB_RAW && (
        <Box sx={{ mb: 2 }}>
          {!selectedLine && (
            <Alert severity="info" sx={{ mb: 2 }}>路線を選択すると、DB に保存されている線形データを読み込みます。</Alert>
          )}

          {selectedLine && (
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
              <Button
                size="small"
                variant="outlined"
                startIcon={loadingRaw ? <CircularProgress size={14} /> : <RefreshIcon />}
                onClick={() => loadRaw(selectedLine)}
                disabled={loadingRaw}
              >
                DB から再読み込み
              </Button>
              {rawMeta && (
                <>
                  <Chip size="small" label={rawMeta.geometryType ?? '形式不明'} />
                  <Chip size="small" color="primary" label={`${rawMeta.coordinatesCount ?? '—'} 座標点`} />
                  <Chip size="small" label={`${(rawMeta.byteLength / 1024).toFixed(1)} KB`} />
                  {rawMeta.updatedAt && (
                    <Chip size="small" variant="outlined" label={`更新: ${new Date(rawMeta.updatedAt).toLocaleString('ja-JP')}`} />
                  )}
                  {rawMeta.sourceUrl && (
                    <Chip size="small" variant="outlined" label={`取得元: ${rawMeta.sourceUrl}`} sx={{ maxWidth: 320 }} />
                  )}
                </>
              )}
            </Box>
          )}

          {rawMissing && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              この路線には線形データが未登録です。GeoJSON を入力して保存すると新規登録されます。
            </Alert>
          )}

          {rawMeta && rawMeta.byteLength > LARGE_GEOJSON_BYTES && (
            <Alert severity="info" sx={{ mb: 2 }}>
              元データが大きいため（{(rawMeta.byteLength / 1024 / 1024).toFixed(1)} MB）、テキスト編集の動作が重くなることがあります。
            </Alert>
          )}

          <TextField
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            size="small"
            fullWidth
            multiline
            rows={16}
            label="line_shapes.geometry_json（DB の元データ）"
            helperText="保存されている GeoJSON をそのまま表示しています。編集して「DB に保存」すると上書きされます（元に戻す機能はありません）"
            disabled={!selectedLine || loadingRaw}
            sx={{ mb: 1 }}
            inputProps={{ style: { fontFamily: 'monospace', fontSize: 12, whiteSpace: 'pre', overflowWrap: 'normal' } }}
          />
        </Box>
      )}

      {inputTab === TAB_URL && (
        <TextField
          value={geoUrl}
          onChange={(e) => setGeoUrl(e.target.value)}
          placeholder="https://example.com/line.geojson"
          size="small"
          fullWidth
          label="GeoJSON URL"
          helperText="サーバーサイドで取得するため CORS の影響を受けません"
          sx={{ mb: 2 }}
        />
      )}

      {inputTab === TAB_PASTE && (
        <TextField
          value={geoText}
          onChange={(e) => setGeoText(e.target.value)}
          placeholder={'{\n  "type": "FeatureCollection",\n  "features": [...]\n}'}
          size="small"
          fullWidth
          multiline
          rows={6}
          label="GeoJSON テキスト"
          helperText="LineString / MultiLineString を含む GeoJSON を貼り付けてください"
          sx={{ mb: 2, fontFamily: 'monospace' }}
          inputProps={{ style: { fontFamily: 'monospace', fontSize: 12 } }}
        />
      )}

      {/* ボタン群 */}
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mb: 2 }}>
        <Button
          variant="outlined"
          startIcon={loadingPreview ? <CircularProgress size={14} /> : <MapIcon />}
          onClick={loadPreview}
          disabled={!hasInput || loadingPreview}
        >
          地図でプレビュー
        </Button>

        <Button
          variant="contained"
          startIcon={saving ? <CircularProgress size={14} color="inherit" /> : <DownloadIcon />}
          onClick={importGeometry}
          disabled={!canImport || saving}
        >
          DB に保存
        </Button>

        {importResult && (
          <Button
            variant="contained"
            color="secondary"
            startIcon={snapping ? <CircularProgress size={14} color="inherit" /> : <MyLocationIcon />}
            onClick={snapAfterImport}
            disabled={snapping}
          >
            停留所をスナップ（position_on_line 計算）
          </Button>
        )}
      </Box>

      {/* 結果表示 */}
      {previewCoords.length > 0 && (
        <Chip label={`プレビュー: ${previewCoords.length} 座標点`} color="primary" size="small" sx={{ mb: 1 }} />
      )}
      {importResult && (
        <Box sx={{ display: 'flex', gap: 1, mb: 1, flexWrap: 'wrap' }}>
          <Chip label={importResult.geometryType} size="small" />
          <Chip label={`${importResult.coordinatesCount} 座標点`} size="small" color="primary" />
          <Chip
            label={importResult.spatialConverted ? 'GEOMETRY型変換済み' : 'geometry_json のみ'}
            size="small"
            color={importResult.spatialConverted ? 'success' : 'warning'}
          />
        </Box>
      )}

      {error   && <Alert severity="error"   sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}
      {success && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSuccess(null)}>{success}</Alert>}

      {/* 地図プレビュー */}
      <GeometryMap
        lineId={selectedLine ? Number(selectedLine) : null}
        previewCoords={previewCoords}
        previewRefs={previewRefs}
        onDeleteVertex={inputTab === TAB_URL ? undefined : removeVertex}
      />

      {/* 手順説明 */}
      <Box sx={{ mt: 3, p: 2, bgcolor: 'background.paper', borderRadius: 1, border: '1px solid', borderColor: 'divider' }}>
        <Typography variant="subtitle2" gutterBottom>操作手順</Typography>
        <Typography variant="body2" color="text.secondary" component="ol" sx={{ pl: 2, m: 0 }}>
          <li>路線を選択</li>
          <li>GeoJSON URL / 貼り付け / 「DB の元データを編集」のいずれかで線形を入力</li>
          <li>「地図でプレビュー」で形状を確認（地図をクリックすると、その地点の緯度経度と最寄頂点の番号が出る）</li>
          <li>「DB に保存」で line_shapes に保存（geometry_json + geometry_data）。線形キャッシュは自動でクリアされる</li>
          <li>「停留所をスナップ」で各停留所の position_on_line を自動計算</li>
          <li style={{ color: '#22c55e' }}>→ 地図上の車両位置が路線形状に沿って表示される</li>
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          ※ 保存は既存の線形を上書きします（世代管理なし）。形状を大きく変えた場合は position_on_line が
          ずれるため「停留所をスナップ」を実行してください。
        </Typography>
      </Box>
    </Box>
  )
}
