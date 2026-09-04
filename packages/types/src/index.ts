// @sendai/types — API と Web で共有する型定義（仙台市地下鉄 / 東北大キャンパスバス）

// -------------------------
// 路線・駅
// -------------------------
export interface Line {
  lineId: number
  lineCode: string | null
  lineName: string
  lineColor: string | null
  operator: string | null
  isActive: boolean
}

export interface Stop {
  stopId: number
  stopCode: string | null
  stopName: string
  lat: number
  lon: number
}

export interface LineStop {
  lineStopId: number
  lineId: number
  stopId: number | null
  stopName: string | null
  stopOrder: number
  lat: number | null
  lon: number | null
  positionOnLine: number | null  // 0.0〜1.0
  distanceToLineM: number | null
  nearestSegmentIdx: number | null
}

// -------------------------
// 運行種別 (trip_type)
// -------------------------
/** DB・API・UI で共有する運行種別の列挙値 */
export const TRIP_TYPES = ['subway', 'campus_bus', 'shuttle', 'special'] as const
export type TripType = typeof TRIP_TYPES[number]

/** UI 表示用ラベル */
export const TRIP_TYPE_LABELS: Record<TripType, string> = {
  subway:     '地下鉄 (subway)',
  campus_bus: 'キャンパスバス (campus_bus)',
  shuttle:    '連絡バス (shuttle)',
  special:    '臨時 (special)',
}

// -------------------------
// 便・時刻表
// -------------------------
export interface Trip {
  tripId: number
  tripNo: string
  tripType: TripType | null
  lineId: number | null
  isActive: boolean
}

export interface TimetableStop {
  stopSequence: number
  lineStopId: number | null
  stopId: number | null
  stopName: string | null
  lat: number | null
  lon: number | null
  positionOnLine: number | null
  lineId: number | null        // この駅時刻が属する線区（複数線区マタギ対応）
  // 共有駅対応: この駅が属する全線区の登録位置。時刻を両（全）路線に反映して在線描画するのに使う
  memberships?: { lineId: number; positionOnLine: number }[]
  arrivalTime: string | null   // HH:MM:SS
  arrivalDay: number           // 始発日からの日数（日マタギ。0=始発日）
  departureTime: string | null // HH:MM:SS
  departureDay: number         // 始発日からの日数
  stopType: string | null      // 'origin' | 'terminal' | 'stop' | 'pass'
}

// -------------------------
// 在線位置
// -------------------------
export type TripStatus =
  | 'running'      // 走行中（区間内補間）
  | 'approaching'  // 始発前（最初の駅に向けて待機）
  | 'departed'     // 出発済みだが次駅情報なし
  | 'arrived'      // 終点到着済み
  | 'no_data'
  | 'unknown'
  | 'realtime'

export interface TripPosition {
  tripId: number
  tripNo: string
  tripType: TripType | null
  lineId: number | null
  lineName: string | null
  lat: number | null
  lon: number | null
  status: TripStatus
  ratio?: number            // 区間内進捗 0.0〜1.0
  /**
   * 始発日オフセット（日マタギの走行インスタンス識別子）。
   * 0=今日始発 / 1=昨日始発 / 2=一昨日始発。
   * 2日以上走る便は同一 tripId のインスタンスが同時に複数返り得る。
   */
  serviceDayOffset?: number
  lastDepartedStop: string | null
  nextArrivalStop: string | null
  /** 行先（終点の停留所名）。地図のマーカー表示に使う */
  destination: string | null
  /** 進行方位（度。0=北、時計回り）。矢印アイコンの向きに使う */
  heading?: number
  /** 臨時増便か。通常運行と見分けが付くように地図で区別する */
  isExtra?: boolean
  lastDepartedTime: string | null
  nextArrivalTime: string | null
  /** 次駅の表示時刻。着時刻が無い通過地は発時刻が入る（サーバー側で解決済み） */
  nextTime: string | null
  /** nextTime の種別。'arr'=着 / 'pass'=通過。終点は常に 'arr' */
  nextTimeKind: 'arr' | 'pass' | null
  /**
   * 遅延情報。GTFS-RT TripUpdate を取り込んだときだけ付く。
   * 所定ダイヤのみで走らせている便では undefined。
   */
  delay?: TripDelayInfo
}

/** 在線位置に重ねる遅延情報（GTFS-RT TripUpdate 由来） */
export interface TripDelayInfo {
  /** 遅延時分。解釈できないときは null */
  minutes: number | null
  /** 遅延の基準になった停留所名。無ければ null */
  stop: string | null
  /** 走行インスタンスの始発日 YYYY-MM-DD */
  depDate: string
  /** 抑止中（停車したまま動かない） */
  held: boolean
  source: 'gtfs-rt' | 'manual'
}

// -------------------------
// 線形 (GeoJSON)
// -------------------------
export interface LineShape {
  lineShapeId: number
  lineId: number
  geometryJson: string | null
  geometryType: string | null
  coordinatesCount: number | null
  sourceUrl: string | null
  isActive: boolean
}

// -------------------------
// API レスポンス共通
// -------------------------
export interface ApiOk<T> {
  ok: true
  data: T
}

/** API エラー詳細（全エンドポイントで統一。lib/errors.ts のヘルパーが生成） */
export interface ApiErrorInfo {
  name: string
  message: string
  causes?: string[]
}

export interface ApiError {
  ok: false
  error: ApiErrorInfo
}

export type ApiResponse<T> = ApiOk<T> | ApiError

// -------------------------
// 時刻表投入ドキュメント（sendai-timetable/v1）
// GTFS / 時刻表 CSV / HTML から起こした中間表現を、この形で投入する
// -------------------------

export const TIMETABLE_DOC_FORMAT = 'sendai-timetable/v1'
/** 投入モード。replace は CLI 限定（API は 400 で拒否） */
export const IMPORT_MODES = ['create', 'insert'] as const
export type ImportMode = typeof IMPORT_MODES[number]
/** 停車種別 */
export const STOP_TYPES = ['origin', 'stop', 'pass', 'terminal'] as const
export type StopType = typeof STOP_TYPES[number]

export interface TimetableDocStop {
  stop?: string        // 停留所名（略称可）。stopId とどちらか必須
  stopId?: number      // 停留所マスタID。両方あればこちらを優先
  arr?: string | null     // "H:MM" / "HH:MM:SS" / "24:35" / "通過"
  dep?: string | null
  arrDay?: number | null  // 省略時は自動繰上げ（PLAN.md §3.2 (c)）
  depDay?: number | null
  type?: StopType
  lineId?: number         // 省略時は DP 自動割当
}

export interface TimetableDocTrip {
  tripNo: string
  tripType?: string | null
  serviceDate?: string | null
  lineId?: number
  mode?: ImportMode
  target?: { tripId: number }
  isActive?: boolean
  notes?: string[]
  dayShift?: number | null  // 共有駅が0のときは明示必須（PLAN.md §3.2）
  stops: TimetableDocStop[]
}

export interface TimetableDocument {
  format: string
  revisionCode: string
  source?: string
  defaults?: { tripType?: string; serviceDate?: string | null; mode?: ImportMode }
  trips: TimetableDocTrip[]
}

/** plan が返す既存便の候補 */
export interface ImportCandidate {
  tripId: number
  tripType: string | null
  lineId: number | null
  isActive: boolean
  stopCount: number
  fromName: string | null
  toName: string | null
  fromTime: string | null
  toTime: string | null
  connects: boolean       // 共有駅の時刻が整合するか
  dayShift: number | null // 整合する場合の始発日差
}

export interface ImportResolution {
  tripNo: string
  action: 'create' | 'useExisting'
  tripId?: number
}

/** plan が返す、確定後の時刻と day（投入前の目視確認用） */
export interface ResolvedTimeRow {
  stop: string
  arr: string | null
  arrDay: number | null
  dep: string | null
  depDay: number | null
  absArr: number | null
  absDep: number | null
  label: string           // 例 "翌 00:35"
}

export interface ImportTripPlan {
  tripNo: string
  mode: ImportMode
  candidates: ImportCandidate[]
  recommendedTripId: number | null
  autoResolution: ImportResolution | null   // 候補2本以上なら null（要選択）
  diff: { insert: number; skipExisting: number; assignedLines: number[] }
  dayShift: number
  dayShiftSource: 'shared' | 'explicit' | 'zero'
  resolvedTimes: ResolvedTimeRow[]
}

export interface ImportPlan {
  revisionId: number
  stops: {
    resolved: { input: string; formal: string; stopId: number }[]
    autoCreate: { input: string; formal: string }[]
    unresolved: string[]
  }
  trips: ImportTripPlan[]
  needsResolution: string[]
}

export interface ImportApplyResult {
  createdTrips: { tripNo: string; tripId: number }[]
  updatedTrips: { tripNo: string; tripId: number; inserted: number; skipped: number }[]
  createdStops: { formal: string; stopId: number }[]
  insertedStops: number
  resequenced: number[]
}

// -------------------------
// 欠落駅の入力枠（GET /api/timetable/trips/:id/gaps）
// 時刻・day・種別の推定値は返さない。枠は空でユーザーが入力する（PLAN.md §5）
// -------------------------

export type StopGapType = 'intermediate' | 'line_break' | 'unassigned'

export interface GapSlot {
  stopId: number
  stopName: string | null
  lineStopId: number | null
  lineId: number | null
  stopOrder: number | null
  /**
   * 路線共有駅（line_connections の乗り継ぎ点）か。
   * ここで線区が切り替わるため、この駅の時刻が在線描画のアンカーになる。
   * 入力枠では最重要としてハイライトする（PLAN.md §5.2.2）。
   */
  isConnection?: boolean
  /** isConnection のとき、この駅がつなぐ線区 [手前, 次] */
  betweenLines?: number[]
}

export interface GapRoute {
  routeId: string
  lines: number[]
  via: { stopId: number; stopName: string | null; betweenLines: number[] }[]
  transfers: number
  label: string
  slots: GapSlot[]
}

export interface StopGap {
  type: StopGapType
  afterStopId: number | null
  beforeStopId: number | null
  atStopId?: number | null
  fromName: string | null
  toName: string | null
  lineId?: number | null
  lineName?: string | null
  fromLineId?: number | null
  toLineId?: number | null
  message: string
  slots: GapSlot[]        // line_break では空。経路ごとの routes[].slots を使う
  routes?: GapRoute[]
  truncated?: boolean
  unreachable?: boolean
  bounds?: { afterAbs: number | null; beforeAbs: number | null }
}

// -------------------------
// 公開レイヤ (/api/public/v1) — 外部（他サイト・自前の器）から叩かれる読み取り専用レイヤ
// 表示に必要な値はすべてサーバー側で算出済みで返す。受け取り側は演算しない。
// -------------------------

export interface PublicTrip {
  /** 描画の一意キー。tripId-serviceDayOffset */
  key: string
  no: string
  lat: number
  lon: number
  type: string | null
  lineId: number | null
  line: string | null
  from: string | null
  to: string | null
  fromTime: string | null
  /** 次停留所の時刻。着時刻が無い通過停留所は発時刻が入るので、ラベルは toKind で選ぶ */
  toTime: string | null
  /** toTime の種別。'arr'=着 / 'pass'=通過。終点は常に 'arr' */
  toKind: 'arr' | 'pass' | null
  /** 行先（終点の停留所名） */
  destination: string | null
  status: TripStatus
}

export interface PublicPositions {
  ok: true
  now: string
  trips: PublicTrip[]
}

export interface PublicLine {
  id: number
  name: string
  /** 表示色。未設定路線のフォールバックもサーバー側で解決済み */
  color: string
  coords: [number, number][]
}

export interface PublicLines {
  ok: true
  lines: PublicLine[]
}
