# 仙台市地下鉄 静的データの取り込み — 影響範囲

## 1. 直接影響

| ファイル | 変更 |
|----------|------|
| `apps/api/scripts/subway/*` | 新規。出典定義・取得・ビルド・検算・投入の CLI |
| `data/subway/raw/*` | 新規。出典の原本 10ファイル（CC BY 4.0） |
| `apps/api/src/services/serviceCalendar.ts` | `day_type` に `weekend`（土曜・休日）を追加 |
| `apps/api/src/services/livePositions.ts` | `destination`（行先）を返すようにした |
| `apps/api/src/routes/trips.ts` / `public.ts` | `destination` を応答に載せた |
| `packages/types` | `TripPosition.destination` / `PublicTrip.destination` を追加 |
| `apps/web/components/Map/MapClient.tsx` | マーカーの表示を便名→行先に変更。丸の色を路線色に |
| `apps/api/tsconfig.scripts.json` | 新規。`scripts/` も型検査の対象にする |
| `docker-compose.yml` | 新規。ローカル MariaDB（**3308**） |
| `schema.sql` / `db/schema.ts` | `day_type` のコメントに `weekend` を追記（DDL の型変更なし） |

## 2. DB への影響

`subway:load` を実行すると以下が入る。**既存行は自然キーで upsert** されるので冪等。

| テーブル | 件数 |
|----------|------|
| `timetable_revisions` | 1（`sendai_subway_20230701`） |
| `lines` | 2 |
| `line_shapes` | 2 |
| `stops` | 30 |
| `line_stops` | 30（路線ごとに全削除→再投入） |
| `trips` | 1,046 |
| `trip_timetable` | 15,762（便ごとに全削除→再投入） |

`line_stops` と `trip_timetable` は一意キーが無いため削除→再投入にしている。
**手で追加した停留所や時刻がこの2テーブルにあると消える。**
地下鉄以外のデータ（キャンパスバス）は別の line_code / trip_no を使うので影響しない。

## 3. リスク

| 度合い | 内容 | 対応 |
|--------|------|------|
| 中 | 時刻表の基準日が **2023-07-01** で現行ダイヤより古い可能性 | `timetable_revisions` に基準日を記録済み。交通局サイトと突き合わせ、改正時は `subway:fetch` → `build` → `load` |
| 中 | 祝日に平日ダイヤが出てしまう | `serviceCalendar` は曜日しか見ない。祝日は `service_exceptions`（次フェーズ）で上書きする |
| 低 | 出典の駅座標がホーム中心ではなく駅施設の代表点 | 線形からの乖離は最大 9m なので実用上問題なし |
| 低 | 便名 `NWS001` は出典に無い合成値 | 出典が列車番号を持たないため。UI では行先を出しており利用者には露出しない |

## 4. 検証済み項目

- [x] `subway:build` が 2路線 / 30停留所 / 1,046便 / 15,762停車 を出す
- [x] 停留所の線形からの最大乖離 9m
- [x] `position_on_line` が stop_order と単調増加
- [x] 日跨ぎ便 10本の最終停車が `day = 1`
- [x] `subway:verify` — 在線位置が線形に乗る（最大乖離 7.3m）、時刻別の在線便数が妥当
- [x] `tsc --noEmit`（src + scripts）、`next build`
- [ ] `subway:load` の実投入（ローカル MariaDB 未起動のため未実施）
- [ ] 地図での目視確認（DB 投入後）
