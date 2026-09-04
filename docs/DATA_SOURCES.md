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

### 1.2 地下鉄路線・駅（線形と停留所マスタの出典）— **取り込み済み**

| データ | ファイル | 取得先 |
|--------|----------|--------|
| 地下鉄路線（線形） | `data/subway/raw/opendata_926.kml` | `https://www2.wagmap.jp/sendaicity/sendaicity/opendatafile/map_235/KML/opendata_926.kml` |
| 地下鉄駅（経緯度） | `data/subway/raw/opendata_925.csv` | `https://www2.wagmap.jp/sendaicity/sendaicity/opendatafile/map_235/CSV/opendata_925.csv` |

案内ページ: [地下鉄路線](https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_chikatetsurosen.html) /
[地下鉄駅](https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_chikatetsueki.html) /
[地下鉄駅出口](https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_chikatetsuekideguchi.html)（未使用）
（ダウンロードは「せんだいくらしのマップ」の OpenDataDetail 経由。上の直リンクは同ページが持つ `data-downloadpath`）

ライセンス: クリエイティブ・コモンズ表示 4.0 国際（CC BY 4.0）／仙台市。原本の最終更新は 2025-04-23。

**注意**: KML の東西線は LineString 2本（八木山動物公園→中間点 / 荒井→中間点）に割れている。
`scripts/subway/build.ts` が端点で連結して1本にする。連結しないと在線が途中で直線ワープする。

線形は OpenStreetMap から取る手もある（Stella と同じ Overpass 経由）。
その場合の表示義務は ODbL（`© OpenStreetMap contributors`）。地図の attribution に既に入れてある。

### 1.3 地下鉄時刻表 — **取り込み済み**

仙台市オープンデータに CSV で掲載（南北線・東西線 × 平日/土休 × 上り/下り の 8ファイル）。
掲載ページ: [オープンデータの例](https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/opendata_example.html)
取得先: `https://www.city.sendai.jp/joho-kikaku/shise/security/kokai/documents/{namboku|tozai}_{w|h}_{south|north|east|west}_20230701.csv`
（原本は `data/subway/raw/` に `_20230701` を外した名前で置いてある。文字コードは Shift_JIS）

- 形式は `行先,始発,<停留所名×N>` のヘッダ＋1行1便。全便が全線通し運転で空欄なし
- 土曜と休日は**同一のダイヤ**で提供される → `trips.day_type = 'weekend'` として扱う
- **基準日は令和5年7月1日で、現行ダイヤより古い可能性がある。**
  取り込み内容は [仙台市交通局の時刻表](https://www.kotsu.city.sendai.jp/subway/station/) と突き合わせること
- `timetable_revisions.revision_code = 'sendai_subway_20230701'` に紐づけてある

### 1.4 取り込み手順

```bash
pnpm --filter @sendai/api subway:build    # 原本 → data/subway/build/（DB 不要）
pnpm --filter @sendai/api subway:verify   # 在線計算まで通るか検算（DB 不要）
pnpm --filter @sendai/api subway:load     # seed.sql を DB へ（冪等）
pnpm --filter @sendai/api subway:fetch    # 出典から原本を取り直す（改正時のみ）
```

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

## 2.5 運行日カレンダー（祝日・大学の運休日）— **取り込み済み**

曜日だけでは運行日が決まらない。地下鉄は祝日が休日ダイヤになり、
キャンパスバスは祝日が運休（ただし全学授業日にあたる祝日は運行）。

| データ | ファイル | 出典 |
|--------|----------|------|
| 国民の祝日 | `data/calendar/raw/syukujitsu.csv` | [内閣府「国民の祝日について」](https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html) の [CSV](https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv)（Shift_JIS） |
| 大学の運行日ルール | `data/calendar/raw/campus_calendar.json` | 公式時刻表・運行案内の記載（手入力） |

### キャンパスバスの運行日

- 土曜・日曜・**祝日**は運休
- 夏季 **8/10〜8/14** は運休
- 年末年始 **12/29〜1/3** は運休
- **4/29・10/12 は祝日だが全学授業日のため運行**

> **10/12（スポーツの日）は「10月第2月曜」なので年によって日付が動く。**
> ルールは月日（MM-DD）で持っているので、学年暦が変わったら
> `campus_calendar.json` の `openOnHolidays` を見直すこと。
> `calendar:build` が「その日が実際に祝日か」を年ごとに表示するので確認に使える。

### 注意

内閣府の CSV は**数年先までしか載っていない**（現在の最終年は 2027）。
窓が足りなくなると `calendar:build` が警告を出すので、`calendar:fetch` で取り直す。

```bash
pnpm --filter @sendai/api calendar:fetch   # 出典から取り直す
pnpm --filter @sendai/api calendar:build   # → data/calendar/build/calendar.json
```

## 3. 東北大学のキャンパス境界・建物（候補・未取込）

キャンパスの範囲と建物を地図に描くためのデータ。**調査済み・未実装。**

### 3.1 結論

| 用途 | 採るべきデータ | 理由 |
|------|----------------|------|
| **キャンパス境界** | **OpenStreetMap**（`amenity=university` のポリゴン） | 7キャンパスが名前付きで揃っている。GeoJSON で **17KB / gzip 4.4KB** と軽く、静的バンドルにそのまま入る |
| **建物** | **OpenStreetMap**（`building=*`） | キャンパス内に **468棟**、うち **222棟が名前付き**（「工学部中央棟 (C01)」「機械系1号館」など）。GeoJSON で **144KB / gzip 26KB** |
| 建物の形が甘い／3Dが要るなら | **PLATEAU 仙台市** | 航空測量ベースで形状が正確。ただし CityGML で重く、変換が要る |

いずれも実測値（Overpass で取得して GeoJSON 化し測定）。
現在のバンドルが gzip 16KB なので、**境界だけなら +4KB、建物込みでも +26KB** で収まる。

### 3.2 OpenStreetMap の該当オブジェクト

| キャンパス | OSM ID |
|-----------|--------|
| 川内北 | `way/227327470` |
| 川内南 | `relation/16220685` |
| 青葉山北 | `way/354588904` |
| 青葉山新 | `way/355241223` |
| 青葉山東 | `relation/16218275` |
| 星陵 | `relation/9630340` |
| 片平 | `relation/16205921` |

建物の内訳（キャンパス別）: 片平100 / 青葉山東87 / 星陵71 / 青葉山北70 / 川内北61 / 青葉山新53 / 川内南26。

取得は Overpass。**`overpass-api.de` は 406 を返すので `https://maps.mail.ru/osm/tools/overpass/api/interpreter` を使う。**
大きな bbox を投げると数十MB になるので、キャンパスの外接矩形に絞ること。

### 3.3 ライセンス

| データ | ライセンス | 表示義務 |
|--------|-----------|----------|
| OpenStreetMap | **ODbL** | `© OpenStreetMap contributors`。**取り込むなら地図の出典表示に追記が必要** |
| PLATEAU 仙台市 | CC BY（2022年度版は CC BY 2.1 JP） | 出典表示 |
| 基盤地図情報（建築物の外周線・国土地理院） | 測量法に基づく利用手続き＋利用者登録 | 出典表示 |

> 現在の地図の出典表示に OSM は入っていない（線形は仙台市オープンデータと大学の My Maps 由来）。
> OSM のキャンパス・建物を入れる場合は attribution に ODbL の表示を必ず足すこと。

## 4. 地図タイル

| 用途 | 出典 | 表示義務 |
|------|------|----------|
| 背景地図 | [地理院タイル（淡色）](https://maps.gsi.go.jp/development/ichiran.html) | 出典表示 |
| 路線線形（OSM 由来のとき） | OpenStreetMap | `© OpenStreetMap contributors`（ODbL） |

いずれも `apps/web/components/Map/MapClient.tsx` の `TileLayer` の attribution に記載済み。
