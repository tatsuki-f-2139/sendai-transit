// apps/api/src/services/geo.ts — 地理計算ユーティリティ（API 全体で共用）

/** ハバーサイン公式で2点間の距離をメートル単位で計算する */
export function haversineMeters(
  lat1: number, lon1: number,
  lat2: number, lon2: number,
): number {
  const R = 6_371_000
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLon = ((lon2 - lon1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

/** GeoJSON の [lon, lat] タプル同士の距離（メートル） */
export function haversineLonLat(a: [number, number], b: [number, number]): number {
  return haversineMeters(a[1], a[0], b[1], b[0])
}
