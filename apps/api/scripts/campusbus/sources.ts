// apps/api/scripts/campusbus/sources.ts — 東北大学キャンパスバス／青葉山連絡バスの出典
//
// **出典の唯一の定義。**追加・変更したら docs/DATA_SOURCES.md も同時に更新すること。
// 経路と停留所座標は大学が公開している Google My Maps（公式サイトの「運行区間」ページに埋め込み）。
// 時刻表は公式 PDF からの手起こし（data/campusbus/raw/timetables.json）。

import path from 'node:path'

/** リポジトリルート（このファイルは apps/api/scripts/campusbus/ にある） */
export const REPO_ROOT = path.resolve(__dirname, '../../../..')
export const RAW_DIR = path.join(REPO_ROOT, 'data', 'campusbus', 'raw')
export const BUILD_DIR = path.join(REPO_ROOT, 'data', 'campusbus', 'build')

export const REVISION_CODE = 'tohoku_campusbus_20260904'
export const REVISION_NAME = '東北大学キャンパスバス／青葉山連絡バス（2026-09-04 転記）'
export const REVISION_VALID_FROM: string | null = null

export const OPERATOR = '東北大学'
export const SOURCE_ATTRIBUTION = '東北大学 キャンパスバス運行区間（Google My Maps）／公式時刻表'

/** 運行区間の My Maps。KML は forcekml=1 で取得できる */
const MYMAPS = (mid: string) => `https://www.google.com/maps/d/kml?mid=${mid}&forcekml=1`

export const KML_SOURCES = [
  {
    file: 'campusbus_route.kml',
    url: MYMAPS('16lMR08g9bzDxxW6EpQk0xUJOA8Mclmg'),
    page: 'https://sites.google.com/tohoku.ac.jp/asset-campusbus/japanese/service-route',
    note: 'キャンパスバス運行区間（片平便・星陵便）',
  },
  {
    file: 'aobayama_shuttle_route.kml',
    url: MYMAPS('1SVlgvTFdXaQG4YQz42pPiHKLlD9rncw'),
    page: 'https://sites.google.com/tohoku.ac.jp/asset-aobayamashuttlebus/japanese/service-route',
    note: '青葉山連絡バス運行区間（工学部・薬学部・循環・西澤センター・ナノテラス）',
  },
] as const

/** 手起こしした時刻表 */
export const TIMETABLE_FILE = 'timetables.json'

/**
 * 停留所名 → stop_code。
 * 名前は KML（My Maps）の表記が正。時刻表側の揺れは STOP_ALIAS で寄せる。
 * コードは冪等な upsert の自然キーなので、一度決めたら変えないこと。
 */
export const STOP_CODES: Record<string, string> = {
  '青葉山駅（南1）': 'TU01',
  '青葉山駅（北1）': 'TU02',
  '工学部中央': 'TU03',
  '工学部東': 'TU04',
  '地震火山センター': 'TU05',
  '北青葉山厚生会館': 'TU06',
  '薬学部': 'TU07',
  '理学部北': 'TU08',
  '理学部・薬学部': 'TU09',
  'アドミッション機構': 'TU10',
  '植物園入口': 'TU11',
  '片平キャンパス': 'TU12',
  '星陵キャンパス': 'TU13',
  '農学部': 'TU14',
  'UH青葉山': 'TU15',
  'サイエンスパーク': 'TU16',
  'ナノテラス': 'TU17',
  '西澤センター': 'TU18',
}

/**
 * 時刻表側の表記 → KML の停留所名。
 * 半角括弧と、アドミッション機構の旧称「入試センター前」を寄せる。
 */
export const STOP_ALIAS: Record<string, string> = {
  '青葉山駅(南1)': '青葉山駅（南1）',
  '青葉山駅(北1)': '青葉山駅（北1）',
  '入試センター前': 'アドミッション機構',
}

/** 1つの運行系統（便）。KML の Folder 1つ＋時刻表の1 route に対応する */
export interface RouteDef {
  /** timetables.json の route.code */
  code: string
  /** KML ファイル名 */
  kmlFile: string
  /** KML の Folder 名に含まれる文字列（LineString を引くため） */
  folder: string
  /** 表示名。方向名を付けて line_name にする */
  name: string
  /** 表示色。公式 PDF の系統色に合わせる */
  color: string
  /** trips.trip_type */
  tripType: 'campus_bus' | 'shuttle'
}

export const ROUTE_DEFS: RouteDef[] = [
  { code: 'KA', kmlFile: 'campusbus_route.kml',          folder: '片平便',         name: '片平便',         color: '#C2185B', tripType: 'campus_bus' },
  { code: 'SE', kmlFile: 'campusbus_route.kml',          folder: '星陵便',         name: '星陵便',         color: '#8BC34A', tripType: 'campus_bus' },
  { code: 'AE', kmlFile: 'aobayama_shuttle_route.kml',   folder: '工学部方面行',   name: '工学部方面便',   color: '#F57C00', tripType: 'shuttle' },
  { code: 'AP', kmlFile: 'aobayama_shuttle_route.kml',   folder: '薬学部方面便',   name: '薬学部方面便',   color: '#3F51B5', tripType: 'shuttle' },
  { code: 'LP', kmlFile: 'aobayama_shuttle_route.kml',   folder: '青葉山循環便',   name: '青葉山循環便',   color: '#03A9F4', tripType: 'shuttle' },
  { code: 'NZ', kmlFile: 'aobayama_shuttle_route.kml',   folder: '西澤センター便', name: '西澤センター便', color: '#2E7D32', tripType: 'shuttle' },
  { code: 'NT', kmlFile: 'aobayama_shuttle_route.kml',   folder: 'ナノテラス便',   name: 'ナノテラス便',   color: '#D32F2F', tripType: 'shuttle' },
]

/** 停留所が経路の線形から離れてよい上限。バス停は道路端なので鉄道駅より緩い */
export const MAX_SNAP_DIST_M = 150
