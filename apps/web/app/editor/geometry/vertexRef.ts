// 線形エディタ: 地図上の頂点と、元 GeoJSON テキスト上の位置の対応
// MultiLineString は表示用に平坦化するため、平坦化後の番号だけでは
// テキストのどこを直せばよいか分からない。元の構造上の位置を保持する。

export interface VertexRef {
  /** MultiLineString のセグメント番号。LineString は null */
  seg: number | null
  /** セグメント内（LineString は全体）の座標番号 */
  i: number
}

/** 元 GeoJSON でのパス表記（例: coordinates[1234] / coordinates[2][15]） */
export function formatVertexRef(ref: VertexRef): string {
  return ref.seg === null ? `coordinates[${ref.i}]` : `coordinates[${ref.seg}][${ref.i}]`
}

/** FeatureCollection / Feature / Geometry のいずれからも geometry を取り出す */
export function extractGeometry(geo: Record<string, unknown>): Record<string, unknown> | null {
  const g = (geo?.type === 'FeatureCollection'
    ? (geo.features as Record<string, unknown>[])?.[0]?.geometry
    : geo?.type === 'Feature'
      ? (geo.geometry as Record<string, unknown>)
      : geo) as Record<string, unknown> | undefined
  return g ?? null
}

/**
 * geometry を地図表示用に平坦化しつつ、元 GeoJSON 上の位置を並行して返す。
 * MultiLineString は平坦化すると通し番号になり、テキストのどこを直せばよいか
 * 分からなくなるため、seg / i を保持する。
 * @returns coords は Leaflet 順 [lat, lon]、refs は coords と同じ並び
 */
export function flattenGeometry(
  geometry: Record<string, unknown> | null,
): { coords: [number, number][]; refs: VertexRef[] } {
  const coords: [number, number][] = []
  const refs: VertexRef[] = []

  if (geometry?.type === 'MultiLineString') {
    const segs = (geometry.coordinates as [number, number][][]) ?? []
    segs.forEach((seg, s) => {
      seg.forEach(([lon, lat], i) => {
        coords.push([lat, lon]) // GeoJSON は [lon, lat] → Leaflet は [lat, lon]
        refs.push({ seg: s, i })
      })
    })
  } else {
    const line = (geometry?.coordinates as [number, number][]) ?? []
    line.forEach(([lon, lat], i) => {
      coords.push([lat, lon])
      refs.push({ seg: null, i })
    })
  }

  return { coords, refs }
}

/** LineString / MultiLineString の1セグメントとして成立する最小点数 */
export const MIN_LINE_POINTS = 2

export type DeleteResult =
  | { ok: true; geo: Record<string, unknown> }
  | { ok: false; message: string }

/**
 * geo（GeoJSON 全体）から ref の頂点を削除する。ラッパや properties を保つため
 * geometry だけでなく全体を受け取り、破壊的変更はせず呼び出し側で stringify する。
 * @param expectedLonLat 削除対象の座標。テキストが編集されて index がずれていないかの確認用
 */
export function deleteVertex(
  geo: Record<string, unknown>,
  ref: VertexRef,
  expectedLonLat: [number, number],
): DeleteResult {
  const geometry = extractGeometry(geo)
  if (!geometry) return { ok: false, message: 'GeoJSON から geometry を取り出せません' }

  const isMulti = geometry.type === 'MultiLineString'
  if (isMulti !== (ref.seg !== null)) {
    return { ok: false, message: 'テキストの形式が変わっています。もう一度プレビューしてください' }
  }

  const line = (isMulti
    ? (geometry.coordinates as [number, number][][])?.[ref.seg as number]
    : (geometry.coordinates as [number, number][])) as [number, number][] | undefined

  if (!line) return { ok: false, message: '対象のセグメントが見つかりません' }

  const target = line[ref.i]
  if (!target) {
    return { ok: false, message: 'テキストが変更されています。もう一度プレビューしてください' }
  }

  // index ずれの誤削除を防ぐ（プレビュー後にテキストを手編集した場合など）
  if (target[0] !== expectedLonLat[0] || target[1] !== expectedLonLat[1]) {
    return { ok: false, message: 'テキストが変更されています。もう一度プレビューしてください' }
  }

  if (line.length <= MIN_LINE_POINTS) {
    return {
      ok: false,
      message: `これ以上削除すると線分として成立しません（最低 ${MIN_LINE_POINTS} 点必要）`,
    }
  }

  line.splice(ref.i, 1)
  return { ok: true, geo }
}
