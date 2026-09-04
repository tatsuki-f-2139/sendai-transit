# Stella v2 論理部の複製と独立リポジトリ化 — 開発計画

## 1. 概要

Stella v2（JR貨物 在線表示）の**位置計算ロジックだけ**を複製し、
仙台市営地下鉄・東北大学キャンパスバスの走行位置表示アプリとして
`C:\Users\f_ta4\Documents\sendai-transit` に独立リポジトリを起こす。

既存プログラム（ODTI / Stella）とは**コード・DB・ポート・サーバーをすべて分離**する。

## 2. 複製したもの（論理部）

| ファイル | 役割 |
|----------|------|
| `services/tripPosition.ts` | 時刻表→線形上の座標。日跨ぎ・区間内補間・線形射影 |
| `services/timetableSnapshot.ts` | 時刻表 JOIN の 10 分キャッシュ |
| `services/shapeCache.ts` | 線形 GeoJSON のパース結果を 1 時間キャッシュ |
| `services/timetableImport.ts` | 時刻表投入の規則（day / 名寄せ / 路線割当 / 再採番） |
| `services/stopSuggest.ts` | 欠落停留所の検出 |
| `services/mergeTrips.ts` / `geo.ts` | 便の統合 / 地理計算 |
| `routes/lines.ts` `routes/timetable.ts` | 路線・停留所・線形・時刻表の CRUD |
| `lib/errors.ts` `lib/ttlCache.ts` `lib/writeGuard.ts` | 共通基盤 |
| `apps/web` の地図・エディタ・hooks | 表示側 |

## 3. 複製しなかったもの

JR貨物固有・他システム依存のため落とした。

- 機関車運用（`dutyParse` / `dutyRelay` / `dutyResolve` / `dutyAssignments` / `dutyManual`）
- 遅延（`delayParse` / `delayOverlay` / `delayInterp` / `delayMerge` / `delayManual` / `trainOpsOverlay`）
- 4gousya.net 連携（`export.ts` / `exportWhitelist` / `carIcons` / `diaZIndex`）
- 一般駅オーダー（`generalStations`）、ルート俯瞰（`routeInspect`）
- `dia_z_set` / `dia_z_form` / `train_delays` など photo DB 同居テーブル一切
- 貨物駅の名寄せ辞書（`STOP_ALIAS` は空にして再構築する）

## 4. 語彙の差し替え

| Stella | 本リポ |
|--------|--------|
| `trains` / 列車 | `trips` / 便 |
| `train_timetable` | `trip_timetable` |
| `stations` / 駅 | `stops` / 停留所 |
| `line_stations` | `line_stops` |
| `@stella/types` | `@sendai/types` |
| `/api/stella/v1` | `/api/public/v1` |

`lines` / `line_shapes` / `line_connections` は路線を指す語としてそのまま残した
（`LineString` などジオメトリ語彙との衝突を避けるため）。

## 5. 新規に足したもの

- `trips.day_type`（`daily` / `weekday` / `saturday` / `holiday`）と
  `services/serviceCalendar.ts`。平日・土曜・休日ダイヤを振り分ける。
  判定は**その走行インスタンスの始発日**で行う（日をまたぐ終電が消えないように）。
- `TripDelayInfo`（GTFS-RT TripUpdate 用の最小形）。API 側は現状まだ埋めない。
- `docs/DATA_SOURCES.md`。出典とライセンス表示義務をまとめる。

## 6. 分離の担保

| 項目 | Stella v2 | 本リポ |
|------|-----------|--------|
| DB | `odti_e231` | `sendai_transit` |
| API ポート | 3001 | **3011** |
| Web ポート | 3000 | **3010** |
| npm scope | `@stella/*` | `@sendai/*` |
| リポジトリ | odti-data 内 `sub_systems/stella_v2` | 独立（project の外） |

## 7. 次フェーズ（このコミットには含まない）

1. 地下鉄の路線線形・駅座標の投入（仙台市オープンデータ or OSM）
2. 地下鉄時刻表（CSV）→ `sendai-timetable/v1` 変換 CLI
3. キャンパスバスの停留所・時刻表（PDF から手起こし）投入
4. 学年暦・祝日の例外テーブル `service_exceptions`
5. 仙台市営バス GTFS-RT の調査続行（地下鉄フィードの有無・エンドポイント）
6. サーバー配置（Stella とは別の pm2 プロセス・別 DB ユーザー）
