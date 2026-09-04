// apps/api/scripts/subway/sources.ts — 仙台市地下鉄 静的オープンデータの出典
//
// **出典 URL の唯一の定義。**追加・変更したら docs/DATA_SOURCES.md も同時に更新すること。
// いずれも CC BY 4.0（仙台市）。原本は data/subway/raw/ にコミットしてある。

import path from 'node:path'

/** リポジトリルート（このファイルは apps/api/scripts/subway/ にある） */
export const REPO_ROOT = path.resolve(__dirname, '../../../..')
export const RAW_DIR = path.join(REPO_ROOT, 'data', 'subway', 'raw')
export const BUILD_DIR = path.join(REPO_ROOT, 'data', 'subway', 'build')

/** 時刻表の基準日。timetable_revisions に入れる */
export const REVISION_CODE = 'sendai_subway_20230701'
export const REVISION_NAME = '仙台市地下鉄 時刻表（令和5年7月1日基準）'
export const REVISION_VALID_FROM = '2023-07-01'

const WAGMAP = 'https://www2.wagmap.jp/sendaicity/sendaicity/opendatafile/map_235'
const CITY_DOC = 'https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/documents'

/** 路線線形（KML）と駅一覧（CSV） */
export const GEO_SOURCES = [
  { file: 'opendata_926.kml', url: `${WAGMAP}/KML/opendata_926.kml`, note: '地下鉄路線（線形）' },
  { file: 'opendata_925.csv', url: `${WAGMAP}/CSV/opendata_925.csv`, note: '地下鉄駅（経緯度）' },
] as const

/** 時刻表 CSV。1ファイル = 1路線 × 1ダイヤ × 1方向 */
export interface TimetableSource {
  file: string
  url: string
  /** lines.line_code */
  lineCode: 'N' | 'T'
  /** trips.day_type */
  dayType: 'weekday' | 'weekend'
  /** trip_no に使う方向コード。S=南行 N=北行 E=東行 W=西行 */
  dir: 'S' | 'N' | 'E' | 'W'
}

export const TIMETABLE_SOURCES: TimetableSource[] = [
  { file: 'namboku_w_south.csv', lineCode: 'N', dayType: 'weekday', dir: 'S', url: `${CITY_DOC}/namboku_w_south_20230701.csv` },
  { file: 'namboku_w_north.csv', lineCode: 'N', dayType: 'weekday', dir: 'N', url: `${CITY_DOC}/namboku_w_north_20230701.csv` },
  { file: 'namboku_h_south.csv', lineCode: 'N', dayType: 'weekend', dir: 'S', url: `${CITY_DOC}/namboku_h_south_20230701.csv` },
  { file: 'namboku_h_north.csv', lineCode: 'N', dayType: 'weekend', dir: 'N', url: `${CITY_DOC}/namboku_h_north_20230701.csv` },
  { file: 'tozai_w_east.csv',    lineCode: 'T', dayType: 'weekday', dir: 'E', url: `${CITY_DOC}/tozai_w_east_20230701.csv` },
  { file: 'tozai_w_west.csv',    lineCode: 'T', dayType: 'weekday', dir: 'W', url: `${CITY_DOC}/tozai_w_west_20230701.csv` },
  { file: 'tozai_h_east.csv',    lineCode: 'T', dayType: 'weekend', dir: 'E', url: `${CITY_DOC}/tozai_h_east_20230701.csv` },
  { file: 'tozai_h_west.csv',    lineCode: 'T', dayType: 'weekend', dir: 'W', url: `${CITY_DOC}/tozai_h_west_20230701.csv` },
]

/** 路線の定義。線形は station_order 1 の停留所が position_on_line≈0 になる向きへ正規化する */
export const LINE_DEFS = [
  { lineCode: 'N', lineName: '仙台市地下鉄南北線', lineColor: '#00A65D', kmlName: '仙台市地下鉄 南北線', codePrefix: 'N', headStop: '泉中央' },
  { lineCode: 'T', lineName: '仙台市地下鉄東西線', lineColor: '#0068B7', kmlName: '仙台市地下鉄 東西線', codePrefix: 'T', headStop: '八木山動物公園' },
] as const

export const OPERATOR = '仙台市交通局'
export const SOURCE_ATTRIBUTION = '仙台市オープンデータ (CC BY 4.0)'
