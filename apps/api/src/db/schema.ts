// apps/api/src/db/schema.ts — Drizzle スキーマ定義 (sendai_transit)
// schema.sql と 1:1 で対応させること。変更時は両ファイルを同時に更新。

import {
  mysqlTable,
  int,
  varchar,
  boolean,
  float,
  timestamp,
  datetime,
  text,
  longtext,
  json,
  index,
  uniqueIndex,
} from 'drizzle-orm/mysql-core'

// -------------------------
// timetable_revisions — 時刻表改正マスタ
// -------------------------
export const timetableRevisions = mysqlTable(
  'timetable_revisions',
  {
    revisionId:   int('revision_id').primaryKey().autoincrement(),
    revisionCode: varchar('revision_code', { length: 50 }).notNull(),
    revisionName: varchar('revision_name', { length: 200 }),
    validFrom:    varchar('valid_from', { length: 10 }),
    isActive:     boolean('is_active').default(true).notNull(),
    createdAt:    timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uk_revision_code').on(t.revisionCode)],
)

// -------------------------
// lines — 路線マスタ
// -------------------------
export const lines = mysqlTable(
  'lines',
  {
    lineId:    int('line_id').primaryKey().autoincrement(),
    lineCode:  varchar('line_code', { length: 20 }),
    lineName:  varchar('line_name', { length: 100 }).notNull(),
    lineColor: varchar('line_color', { length: 20 }),
    operator:  varchar('operator', { length: 100 }),
    isActive:  boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (t) => [
    uniqueIndex('uk_line_code').on(t.lineCode),
    index('idx_is_active').on(t.isActive),
  ],
)

// -------------------------
// route_categories — GTFSルートカテゴリ
// -------------------------
export const routeCategories = mysqlTable(
  'route_categories',
  {
    categoryId:   int('category_id').primaryKey().autoincrement(),
    categoryCode: varchar('category_code', { length: 50 }).notNull(),
    categoryName: varchar('category_name', { length: 200 }),
    createdAt:    timestamp('created_at').defaultNow().notNull(),
    updatedAt:    timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (t) => [uniqueIndex('uk_category_code').on(t.categoryCode)],
)

// -------------------------
// trips — 便マスタ
// -------------------------
export const trips = mysqlTable(
  'trips',
  {
    tripId:               int('trip_id').primaryKey().autoincrement(),
    revisionId:            int('revision_id'),
    lineId:                int('line_id'),
    serviceDate:           varchar('service_date', { length: 10 }),
    tripNo:               varchar('trip_no', { length: 50 }).notNull(),
    tripType:             varchar('trip_type', { length: 50 }),
    // 運行日区分。daily=毎日 / weekday=平日 / saturday=土曜 / holiday=日曜・祝日 / weekend=土曜・休日
    dayType:              varchar('day_type', { length: 16 }).default('daily').notNull(),
    originStopId:       int('origin_stop_id'),
    destinationStopId:  int('destination_stop_id'),
    isActive:              boolean('is_active').default(true).notNull(),
    createdAt:             timestamp('created_at').defaultNow().notNull(),
    updatedAt:             timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (t) => [
    uniqueIndex('uk_revision_date_no').on(t.revisionId, t.serviceDate, t.tripNo),
    index('idx_trip_no').on(t.tripNo),
    index('idx_line_id').on(t.lineId),
    index('idx_is_active').on(t.isActive),
    index('idx_day_type').on(t.dayType),
    index('idx_revision_id').on(t.revisionId),
  ],
)

// -------------------------
// stops — 停留所マスタ（停留所名・座標の唯一の出典。line_stops は stop_id で参照）
// -------------------------
export const stops = mysqlTable(
  'stops',
  {
    stopId:   int('stop_id').primaryKey().autoincrement(),
    stopCode: varchar('stop_code', { length: 32 }),
    stopName: varchar('stop_name', { length: 128 }).notNull(),
    stopLat:  float('stop_lat'),
    stopLon:  float('stop_lon'),
    groupCode:   varchar('group_code', { length: 64 }),
    isActive:    boolean('is_active').default(true).notNull(),
    createdAt:   timestamp('created_at').defaultNow().notNull(),
    updatedAt:   timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (t) => [
    uniqueIndex('uk_stop_code').on(t.stopCode),
    index('idx_stop_name').on(t.stopName),
  ],
)

// -------------------------
// line_stops — 路線上の停留所マッピング
// -------------------------
export const lineStops = mysqlTable(
  'line_stops',
  {
    lineStopId:     int('line_stop_id').primaryKey().autoincrement(),
    lineId:            int('line_id').notNull(),
    stopId:         int('stop_id'),              // FK → stops（停留所マスタ。停留所名・座標の唯一の出典）
    stopOrder:      int('stop_order').notNull(),
    positionOnLine:    float('position_on_line'),      // 0.0〜1.0
    distanceToLineM:   float('distance_to_line_m'),
    nearestSegmentIdx: int('nearest_segment_idx'),
    createdAt:         timestamp('created_at').defaultNow().notNull(),
    updatedAt:         timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (t) => [
    index('idx_line_id').on(t.lineId),
    index('idx_stop_order').on(t.lineId, t.stopOrder),
    index('idx_position_on_line').on(t.lineId, t.positionOnLine),
    index('idx_stop_id').on(t.stopId),
  ],
)

// -------------------------
// line_connections — 路線同士の接続停留所（複数路線マタギの切替点）
// -------------------------
export const lineConnections = mysqlTable(
  'line_connections',
  {
    connectionId: int('connection_id').primaryKey().autoincrement(),
    lineIdA:      int('line_id_a').notNull(),
    lineIdB:      int('line_id_b').notNull(),
    stopId:    int('stop_id').notNull(),
    createdAt:    timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uk_conn').on(t.lineIdA, t.lineIdB, t.stopId),
    index('idx_stop').on(t.stopId),
  ],
)

// -------------------------
// trip_timetable — 便の時刻表
// -------------------------
export const tripTimetable = mysqlTable(
  'trip_timetable',
  {
    id:             int('id').primaryKey().autoincrement(),
    tripId:        int('trip_id').notNull(),
    lineStopId:  int('line_stop_id'),
    stopId:      int('stop_id'),
    stopSequence:   int('stop_sequence').notNull(),
    arrivalTime:    varchar('arrival_time', { length: 8 }),    // HH:MM:SS
    arrivalDay:     int('arrival_day').default(0).notNull(),   // 始発日からの日数（日マタギ）
    departureTime:  varchar('departure_time', { length: 8 }),  // HH:MM:SS
    departureDay:   int('departure_day').default(0).notNull(), // 始発日からの日数（日マタギ）
    stopType:       varchar('stop_type', { length: 20 }),
    createdAt:      timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_trip_id').on(t.tripId),
    index('idx_line_stop_id').on(t.lineStopId),
    index('idx_stop_seq').on(t.tripId, t.stopSequence),
  ],
)

// -------------------------
// line_shapes — 路線の線形 GeoJSON
// -------------------------
export const lineShapes = mysqlTable(
  'line_shapes',
  {
    lineShapeId:              int('line_shape_id').primaryKey().autoincrement(),
    lineId:                   int('line_id').notNull().unique(),
    geometryJson:             longtext('geometry_json'),    // SQL の LONGTEXT に対応
    geometryType:             varchar('geometry_type', { length: 50 }),
    coordinatesCount:         int('coordinates_count'),
    sourceUrl:                varchar('source_url', { length: 500 }),
    sourceType:               varchar('source_type', { length: 50 }),
    lastUpdatedFromSource:    timestamp('last_updated_from_source'),
    isActive:                 boolean('is_active').default(true).notNull(),
    createdAt:                timestamp('created_at').defaultNow().notNull(),
    updatedAt:                timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (t) => [
    index('idx_line_id').on(t.lineId),
    index('idx_is_active').on(t.isActive),
  ],
)

// -------------------------
// operation_disruptions — 運行障害情報
// -------------------------
export const operationDisruptions = mysqlTable(
  'operation_disruptions',
  {
    id:            int('id').primaryKey().autoincrement(),
    lineId:        int('line_id'),
    fromStopId: int('from_stop_id'),
    toStopId:   int('to_stop_id'),
    description:   text('description'),
    startTime:     datetime('start_time'),
    endTime:       datetime('end_time'),
    isActive:      boolean('is_active').default(true).notNull(),
    createdAt:     timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_line_id').on(t.lineId),
    index('idx_is_active').on(t.isActive),
  ],
)

