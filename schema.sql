-- ============================================================
-- Sendai Transit — sendai_transit データベーススキーマ
-- 仙台市地下鉄 / 東北大学キャンパスバス 走行位置表示
-- 生成日: 2026-09-04（Stella v2 の schema.sql をベースに語彙を差し替え）
-- apps/api/src/db/schema.ts と 1:1 で対応させること
-- ============================================================

CREATE DATABASE IF NOT EXISTS `sendai_transit`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `sendai_transit`;

-- ============================================================
-- timetable_revisions — 時刻表改正マスタ
-- ============================================================
CREATE TABLE IF NOT EXISTS `timetable_revisions` (
  `revision_id`   INT          NOT NULL AUTO_INCREMENT,
  `revision_code` VARCHAR(50)  NOT NULL,
  `revision_name` VARCHAR(200) DEFAULT NULL,
  `valid_from`    VARCHAR(10)  DEFAULT NULL COMMENT 'YYYY-MM-DD',
  `is_active`     TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at`    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`revision_id`),
  UNIQUE KEY `uk_revision_code` (`revision_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='時刻表改正管理';

-- ============================================================
-- lines — 路線マスタ
-- ============================================================
CREATE TABLE IF NOT EXISTS `lines` (
  `line_id`    INT          NOT NULL AUTO_INCREMENT,
  `line_code`  VARCHAR(20)  DEFAULT NULL COMMENT '路線コード',
  `line_name`  VARCHAR(100) NOT NULL    COMMENT '路線名',
  `line_color` VARCHAR(20)  DEFAULT NULL COMMENT '表示色 (#RRGGBB)',
  `operator`   VARCHAR(100) DEFAULT NULL COMMENT '運営会社',
  `is_active`  TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`line_id`),
  UNIQUE KEY `uk_line_code` (`line_code`),
  KEY `idx_is_active` (`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='路線マスタ';

-- ============================================================
-- route_categories — GTFSルートカテゴリ
-- ============================================================
CREATE TABLE IF NOT EXISTS `route_categories` (
  `category_id`   INT          NOT NULL AUTO_INCREMENT,
  `category_code` VARCHAR(50)  NOT NULL,
  `category_name` VARCHAR(200) DEFAULT NULL,
  `created_at`    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`category_id`),
  UNIQUE KEY `uk_category_code` (`category_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='GTFSルートカテゴリ';

-- ============================================================
-- trips — 便マスタ
-- ============================================================
CREATE TABLE IF NOT EXISTS `trips` (
  `trip_id`               INT          NOT NULL AUTO_INCREMENT,
  `revision_id`            INT          DEFAULT NULL,
  `line_id`                INT          DEFAULT NULL  COMMENT '主路線 FK',
  `service_date`           VARCHAR(10)  DEFAULT NULL  COMMENT '運行日 YYYY-MM-DD',
  `trip_no`               VARCHAR(50)  NOT NULL      COMMENT '便番号',
  `trip_type`              VARCHAR(50)  DEFAULT NULL  COMMENT '便種別: subway/campus_bus/shuttle/special',
  `day_type`               VARCHAR(16)  NOT NULL DEFAULT 'daily'
                                        COMMENT '運行日区分: daily/weekday/saturday/holiday/weekend。始発日の区分に一致する便だけ在線計算に載る',
  `origin_stop_id`      INT          DEFAULT NULL  COMMENT '起点駅 FK → stops',
  `destination_stop_id` INT          DEFAULT NULL  COMMENT '終点駅 FK → stops',
  `is_active`              TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at`             TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`             TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`trip_id`),
  UNIQUE KEY `uk_revision_date_no` (`revision_id`, `service_date`, `trip_no`),
  KEY `idx_trip_no`   (`trip_no`),
  KEY `idx_line_id`    (`line_id`),
  KEY `idx_is_active`  (`is_active`),
  KEY `idx_day_type`   (`day_type`),
  KEY `idx_revision_id` (`revision_id`),
  CONSTRAINT `fk_trips_revision` FOREIGN KEY (`revision_id`)
    REFERENCES `timetable_revisions` (`revision_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='便マスタ';

-- ============================================================
-- stops — 停留所マスタ（停留所名・座標の唯一の出典）
-- ============================================================
CREATE TABLE IF NOT EXISTS `stops` (
  `stop_id`   INT            NOT NULL AUTO_INCREMENT,
  `stop_code` VARCHAR(32)    DEFAULT NULL COMMENT '停留所コード',
  `stop_name` VARCHAR(128)   NOT NULL     COMMENT '停留所名',
  `stop_lat`  DECIMAL(10,7)  DEFAULT NULL COMMENT '緯度 WGS84',
  `stop_lon`  DECIMAL(10,7)  DEFAULT NULL COMMENT '経度 WGS84',
  `group_code`   VARCHAR(64)    DEFAULT NULL COMMENT '同一駅グループ',
  `is_active`    TINYINT(1)     NOT NULL DEFAULT 1,
  `created_at`   TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`stop_id`),
  UNIQUE KEY `uk_stop_code` (`stop_code`),
  KEY `idx_stop_name` (`stop_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='停留所マスタ';

-- ============================================================
-- line_stops — 路線上の停留所マッピング
-- 停留所名・座標は保持しない。stops を stop_id で参照する。
-- ============================================================
CREATE TABLE IF NOT EXISTS `line_stops` (
  `line_stop_id`    INT           NOT NULL AUTO_INCREMENT,
  `line_id`            INT           NOT NULL,
  `stop_id`         INT           DEFAULT NULL COMMENT 'FK → stops（停留所マスタ）',
  `stop_order`      INT           NOT NULL     COMMENT '路線上の順序（1=起点）',
  `position_on_line`   FLOAT         DEFAULT NULL COMMENT '線形上の位置 0.0=起点〜1.0=終点（Migration 001 で追加）',
  `distance_to_line_m` FLOAT         DEFAULT NULL COMMENT '駅から線形までの距離（m）',
  `nearest_segment_idx` INT          DEFAULT NULL COMMENT '最近傍セグメントのインデックス',
  `created_at`         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`line_stop_id`),
  KEY `idx_line_id`         (`line_id`),
  KEY `idx_stop_order`   (`line_id`, `stop_order`),
  KEY `idx_position_on_line`(`line_id`, `position_on_line`),
  KEY `idx_stop_id`      (`stop_id`),
  CONSTRAINT `fk_ls_line` FOREIGN KEY (`line_id`)
    REFERENCES `lines` (`line_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='路線上の停留所マッピング';

-- ============================================================
-- trip_timetable — 便の時刻表
-- ============================================================
CREATE TABLE IF NOT EXISTS `trip_timetable` (
  `id`              INT         NOT NULL AUTO_INCREMENT,
  `trip_id`        INT         NOT NULL,
  `line_stop_id` INT         DEFAULT NULL COMMENT '路線駅 FK',
  `stop_id`      INT         DEFAULT NULL COMMENT '駅直接FK（GTFS由来）',
  `stop_sequence`   INT         NOT NULL COMMENT 'この便における停車順序',
  `arrival_time`    VARCHAR(8)  DEFAULT NULL COMMENT '到着時刻 HH:MM:SS',
  `arrival_day`     INT         NOT NULL DEFAULT 0 COMMENT '始発日からの日数(到着)',
  `departure_time`  VARCHAR(8)  DEFAULT NULL COMMENT '出発時刻 HH:MM:SS',
  `departure_day`   INT         NOT NULL DEFAULT 0 COMMENT '始発日からの日数(発車)',
  `stop_type`       VARCHAR(20) DEFAULT NULL COMMENT '停車種別: origin / terminal / stop / pass',
  `created_at`      TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_trip_id`       (`trip_id`),
  KEY `idx_line_stop_id`(`line_stop_id`),
  KEY `idx_stop_seq`       (`trip_id`, `stop_sequence`),
  CONSTRAINT `fk_tt_trip` FOREIGN KEY (`trip_id`)
    REFERENCES `trips` (`trip_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_tt_line_stop` FOREIGN KEY (`line_stop_id`)
    REFERENCES `line_stops` (`line_stop_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='便の時刻表';

-- ============================================================
-- line_connections — 路線同士の接続停留所（複数線区マタギの切替点）
-- ============================================================
CREATE TABLE IF NOT EXISTS `line_connections` (
  `connection_id` INT       NOT NULL AUTO_INCREMENT,
  `line_id_a`     INT       NOT NULL,
  `line_id_b`     INT       NOT NULL,
  `stop_id`    INT       NOT NULL,
  `created_at`    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`connection_id`),
  UNIQUE KEY `uk_conn` (`line_id_a`, `line_id_b`, `stop_id`),
  KEY `idx_stop` (`stop_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='路線同士の接続停留所';

-- ============================================================
-- line_shapes — 路線の線形 GeoJSON
-- ============================================================
CREATE TABLE IF NOT EXISTS `line_shapes` (
  `line_shape_id`             INT          NOT NULL AUTO_INCREMENT,
  `line_id`                   INT          NOT NULL UNIQUE,
  `geometry_json`             LONGTEXT     DEFAULT NULL COMMENT 'GeoJSON テキスト（後方互換用。geometry_data を優先）',
  `geometry_data`             GEOMETRY     DEFAULT NULL COMMENT 'MariaDB Spatial型 WGS84 — Migration 004 で追加',
  `geometry_type`             VARCHAR(50)  DEFAULT NULL COMMENT 'LineString / MultiLineString',
  `coordinates_count`         INT          DEFAULT NULL COMMENT '座標点数',
  `source_url`                VARCHAR(500) DEFAULT NULL,
  `source_type`               VARCHAR(50)  DEFAULT NULL COMMENT 'uedayou / osm / manual',
  `last_updated_from_source`  TIMESTAMP    DEFAULT NULL,
  `is_active`                 TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at`                TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`                TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`line_shape_id`),
  KEY `idx_line_id`  (`line_id`),
  KEY `idx_is_active`(`is_active`),
  CONSTRAINT `fk_ls_shape_line` FOREIGN KEY (`line_id`)
    REFERENCES `lines` (`line_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='路線の幾何形状（GeoJSON）';

-- ============================================================
-- operation_disruptions — 運行障害情報
-- ============================================================
CREATE TABLE IF NOT EXISTS `operation_disruptions` (
  `id`             INT          NOT NULL AUTO_INCREMENT,
  `line_id`        INT          DEFAULT NULL,
  `from_stop_id` INT         DEFAULT NULL,
  `to_stop_id`  INT          DEFAULT NULL,
  `description`    TEXT         DEFAULT NULL,
  `start_time`     DATETIME     DEFAULT NULL,
  `end_time`       DATETIME     DEFAULT NULL,
  `is_active`      TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at`     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_line_id`  (`line_id`),
  KEY `idx_is_active`(`is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='運行障害情報';

-- ============================================================
