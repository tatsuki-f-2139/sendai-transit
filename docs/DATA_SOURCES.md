# データ出典

本アプリが扱う外部データの出典・ライセンス・取得方法。
**出典を追加・変更したらこのファイルを必ず更新すること**（CC BY 4.0 の表示義務があるため）。

調査日: 2026-09-04

---

## 1. 仙台市営地下鉄（南北線・東西線）

### 1.1 走行位置のリアルタイムデータ — **現時点では見つかっていない**

公共交通オープンデータセンター（ODPT）と仙台市オープンデータポータルを調べた範囲では、
**GTFS リアルタイム（GTFS-RT）を出しているのは仙台市営「バス」だけ**で、
地下鉄の車両位置・遅延を配信するフィードは見つからなかった。

- ODPT のデータセットは 2件とも「バス関連情報」
  （[GTFS-JP](https://ckan.odpt.org/dataset/sendai_municipal_bus_realtime_information) /
   [リアルタイム情報](https://ckan.odpt.org/dataset/odpt_sendai_municipal_bus_realtime_information)）。
  リアルタイム側のリソースは VehiclePosition / TripUpdates / Alert の3種（Protocol Buffers, CC BY 4.0）。
  エンドポイント URL はカタログページに出ていないため、利用時に ODPT 側へ要確認。
- 仙台市オープンデータポータルの地下鉄関連は**静的データのみ**（下記 1.2 / 1.3）。

> **したがって地下鉄の走行位置は「時刻表からの推定」で描く。**
> これは Stella v2 の在線計算（`services/tripPosition.ts`）がそのまま担う。
> 後日 GTFS-RT が見つかった／公開されたら、`TripPosition.delay`（`@sendai/types`）に
> TripUpdate の遅延を載せる形で上乗せできるよう、型と UI は用意してある。

### 1.2 地下鉄路線・駅（線形と停留所マスタの出典）

| データ | 掲載元 | 取得先 |
|--------|--------|--------|
| 地下鉄路線 | 仙台市オープンデータ | [案内ページ](https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_chikatetsurosen.html) → [せんだいくらしのマップ](https://www2.wagmap.jp/sendaicity/OpenDataDetail?lid=926&mids=235) |
| 地下鉄駅 | 仙台市オープンデータ | [案内ページ](https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_chikatetsueki.html) → [せんだいくらしのマップ](https://www2.wagmap.jp/sendaicity/OpenDataDetail?lid=925&mids=235) |
| 地下鉄駅出口 | 仙台市オープンデータ | [案内ページ](https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_chikatetsuekideguchi.html) |

ライセンス: クリエイティブ・コモンズ表示 4.0 国際（CC BY 4.0）。

線形は OpenStreetMap から取る手もある（Stella と同じ Overpass 経由）。
その場合の表示義務は ODbL（`© OpenStreetMap contributors`）。地図の attribution に既に入れてある。

### 1.3 地下鉄時刻表

仙台市オープンデータに CSV で掲載（南北線・東西線 × 平日/休日 × 上り/下り）。
掲載ページ: [オープンデータの例](https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_example.html)

- **基準日が古い可能性がある**（確認時点の掲載は令和5年7月1日基準）。
  取り込み時は必ず [仙台市交通局の時刻表](https://www.kotsu.city.sendai.jp/subway/station/) と突き合わせること。
- `timetable_revisions` に改正コードと基準日を必ず入れる。

---

## 2. 東北大学キャンパスバス

| 項目 | 内容 |
|------|------|
| 掲載元 | [東北大学キャンパスバス（公式サイト）](https://sites.google.com/tohoku.ac.jp/asset-campusbus/japanese) |
| 運行区間 | [運行区間ページ](https://sites.google.com/tohoku.ac.jp/asset-campusbus/japanese/運行区間) |
| 青葉山連絡バス | [連絡バスサイト](https://sites.google.com/tohoku.ac.jp/asset-aobayamashuttlebus/japanese) |
| 時刻表の形式 | **PDF（Google Drive 配布）**。機械可読な配信は無し |
| 運行日 | 学年暦に従う（授業日・休業日で運行が変わる） |

- 時刻表は PDF のため、**手作業で中間表現（`sendai-timetable/v1` ドキュメント）に起こして投入**する。
  投入規則は `apps/api/src/services/timetableImport.ts`。
- 停留所座標は公式サイトの運行区間図と地図から起こす。
- 大学の休業期間・臨時増便があるため、`trips.day_type` の曜日判定だけでは足りない。
  学年暦の例外は `service_exceptions` テーブル（次フェーズ）で上書きする。
- 大学サイトの利用条件はオープンデータライセンスではない。**取り込み前に利用可否を確認すること。**

---

## 3. 地図タイル

| 用途 | 出典 | 表示義務 |
|------|------|----------|
| 背景地図 | [地理院タイル（淡色）](https://maps.gsi.go.jp/development/ichiran.html) | 出典表示 |
| 路線線形（OSM 由来のとき） | OpenStreetMap | `© OpenStreetMap contributors`（ODbL） |

いずれも `apps/web/components/Map/MapClient.tsx` の `TileLayer` の attribution に記載済み。
