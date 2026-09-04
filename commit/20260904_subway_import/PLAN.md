# 仙台市地下鉄 静的データの取り込み — 開発計画

## 1. 概要

仙台市営地下鉄（南北線・東西線）の**静的オープンデータ**を DB に取り込み、
Stella v2 由来の在線計算（`services/tripPosition.ts`）でそのまま走行位置を描けるようにする。
リアルタイムの車両位置フィードは使わない（存在しないため。`docs/DATA_SOURCES.md` §1.1）。

## 2. 使う出典

| データ | 形式 | 出典 | 用途 |
|--------|------|------|------|
| 地下鉄路線 | KML | せんだいくらしのマップ `opendata_926.kml` | `line_shapes`（線形） |
| 地下鉄駅 | CSV | せんだいくらしのマップ `opendata_925.csv` | `stops`（30駅・経緯度） |
| 地下鉄時刻表 | CSV × 8 | 仙台市オープンデータ（基準日 2023-07-01） | `trips` / `trip_timetable` |

いずれも CC BY 4.0。原本は `data/subway/raw/` にコミットして再現可能にする。

### 出典データの実測

- `opendata_926.kml` … Placemark 2件。南北線=LineString 112点（富沢→泉中央）、
  東西線=MultiGeometry で LineString 2本（八木山動物公園→中間点 1,716点 / 荒井→中間点 5,456点）。
  **東西線は2本を共有端点で連結し、1本の LineString にする。**
- `opendata_925.csv` … 30行。仙台駅は「仙台駅（南北線）」「仙台駅（東西線）」の2行（座標も別）。
- 時刻表 CSV … `行先,始発,<駅名×N>` のヘッダ＋1行1便。
  全便が全線通し運転（空欄なし・区間運転なし）。日跨ぎ（23:59→0:01）が各ファイル1〜2便。
  便数は 平日 南北157+157 / 東西140+140、土休 南北114+113 / 東西112+113 = **計1,046便**。

## 3. 取り込みの設計

### 3.1 路線 `lines`

| line_code | line_name | line_color | 向き |
|-----------|-----------|-----------|------|
| `N` | 仙台市地下鉄南北線 | `#00A65D` | 泉中央 → 富沢（station_order 昇順） |
| `T` | 仙台市地下鉄東西線 | `#0068B7` | 八木山動物公園 → 荒井 |

線形は station_order 1 の駅が `position_on_line ≈ 0` になる向きへ正規化する。

### 3.2 停留所 `stops`

- `stop_code` は公式の駅ナンバリング（`N01`〜`N17` / `T01`〜`T13`）
- `stop_name` は CSV の名称から末尾の「駅」と「（南北線）／（東西線）」を落とす
- 仙台駅は **2レコード**（`N10` / `T07`）。同一駅であることは `group_code = '仙台'` で表す
  （座標が別なので1レコードに寄せない。`line_connections` は同一 stop_id を要求するため使わない）

### 3.3 路線上の並び `line_stops`

- `stop_order` は時刻表 CSV のヘッダの並び（＝実際の駅順）
- `position_on_line` / `distance_to_line_m` は `tripPosition.projectOntoLine()` で線形へ垂線射影して求める
  （Stella の snap-stations と同じ規則。**再実装しない**）
- 乖離が 300m を超えたら異常としてビルドを失敗させる（線形と駅の突き合わせミスの検出）

### 3.4 便 `trips` / `trip_timetable`

- CSV 1行 = 1便。`trip_no` は `{N|T}{W|H}{方向}{通し3桁}`（例 `NWS001` = 南北線・平日・南行・1本目）
- `trip_type` = `subway`
- `day_type` = `weekday`（平日ダイヤ） / `weekend`（土曜・休日ダイヤ）
  → **`weekend` を day_type に追加する**（出典が土曜と休日を1つのダイヤで出しているため）
- `origin_stop_id` / `destination_stop_id` は CSV の「始発」「行先」から解決
- 時刻は `timetableImport.resolveTime()` で解決する。日跨ぎ（`23:59` → `0:01`）は
  自動繰上げで `day = 1` になる。**規則を再実装しない**
- 出典は1駅1時刻しか持たないため、`arrival_time` と `departure_time` に同じ値を入れる
- `stop_type` は先頭 `origin` / 末尾 `terminal` / 途中 `stop`
- `timetable_revisions` に `sendai_subway_20230701`（valid_from 2023-07-01）を作り、全便を紐づける

## 4. スクリプト構成

```
apps/api/scripts/subway/
├── sources.ts   # 出典URLの一覧（唯一の出典定義）
├── fetch.ts     # 出典 → data/subway/raw/（再取得用。原本はコミット済み）
├── build.ts     # raw → data/subway/build/*.json + seed.sql（DB不要・検証可能）
└── load.ts      # seed.sql を DB へ適用（mysql2。冪等）
```

`build` は DB に触らないので、DB が無くてもパース・幾何・day 計算を検証できる。

## 5. 併せて入れる変更

- `serviceCalendar`: `day_type` に `weekend`（土曜・休日）を追加
- `TripPosition.destination`: 行先の停留所名を返す。
  地下鉄は便名（`NWS001`）が利用者にとって無意味なので、
  **地図のマーカーは行先を表示する**（便名はツールチップ／ポップアップに残す）

## 6. 検証

`subway:verify` は DB を使わず、build 出力を timetableSnapshot と同じ形に組み直して
`calcPositions` を実際に走らせる。DB へ流す前に「地図に何が出るか」を確かめられる。

| 項目 | 結果 |
|------|------|
| 路線 | 2（南北線 112点 / 東西線 7,171点＝KMLの2本を連結） |
| 停留所 | 30（最大乖離 **9m**） |
| 便 | 1,046（うち日跨ぎ 10） |
| 停車 | 15,762 |
| `position_on_line` が stop_order と同順 | OK（build 側で検証。南北線は KML の向きが逆なので反転している） |
| 日跨ぎ便の最終停車が `day = 1` | OK（例 `NWS157` 23:43 → 翌 00:11） |
| 在線位置が線形に乗るか | OK（最大乖離 **7.3m**） |
| 時刻別の在線便数 | 04:30=0 / 07:45=29 / 12:00=13 / 18:30=23 / 23:50=8 / 00:05=4 |
| `tsc --noEmit`（src + scripts） | 通過 |

未実施: DB への実投入（`subway:load`）。ローカルの MariaDB が未起動のため。
`docker compose up -d` 後に実行する。
