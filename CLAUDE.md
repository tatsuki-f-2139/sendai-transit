# Sendai Transit — 開発ポリシー

## プロジェクト概要
仙台市営地下鉄（南北線・東西線）と東北大学キャンパスバスの走行位置を
リアルタイムに地図表示する Web アプリケーション。

Stella v2（JR貨物 在線表示・別リポジトリ）の**論理部だけ**を複製して起こした独立リポジトリ。
コード・DB・サーバーはすべて Stella とは分離する。Stella 側のテーブル・API・
運用データ（dia_z_set / train_delays 等）には一切依存しない。

開発時は本ファイルをすべて読み、これに準拠すること。
指示された内容以外の改変は認められない。

---

## 1. ディレクトリ構造

```
sendai-transit/
├── apps/
│   ├── api/                  # Hono バックエンド (port 3011)
│   │   ├── src/
│   │   │   ├── index.ts      # エントリポイント
│   │   │   ├── db/
│   │   │   │   ├── index.ts  # Drizzle 接続
│   │   │   │   └── schema.ts # テーブル定義（schema.sql と 1:1）
│   │   │   ├── routes/
│   │   │   │   ├── trips.ts      # 便一覧・在線位置
│   │   │   │   ├── lines.ts      # 路線・停留所・線形
│   │   │   │   ├── timetable.ts  # 時刻表の投入・編集
│   │   │   │   └── public.ts     # 公開レイヤ /api/public/v1（読み取り専用・CORS 全開放）
│   │   │   └── services/
│   │   │       ├── tripPosition.ts     # 位置計算の中核（時刻表→線形上の座標）
│   │   │       ├── livePositions.ts    # 在線位置の算出（routes 共用）
│   │   │       ├── timetableSnapshot.ts# 時刻表 JOIN の共有キャッシュ（10分）
│   │   │       ├── shapeCache.ts       # 線形 GeoJSON の共有キャッシュ（1時間）
│   │   │       ├── timetableImport.ts  # 時刻表投入の規則（day/名寄せ/路線割当/再採番）
│   │   │       ├── serviceCalendar.ts  # 平日／土曜／休日ダイヤの判定
│   │   │       ├── stopSuggest.ts      # 欠落停留所の検出
│   │   │       ├── mergeTrips.ts
│   │   │       └── geo.ts
│   │   └── scripts/
│   │       └── subway/       # 仙台市地下鉄 静的オープンデータの取り込み CLI
│   │           ├── sources.ts  # 出典URLの唯一の定義
│   │           ├── fetch.ts    # 出典 → data/subway/raw/
│   │           ├── build.ts    # raw → data/subway/build/（DB不要）
│   │           ├── verify.ts   # 在線計算まで通るか検算（DB不要）
│   │           └── load.ts     # seed.sql を DB へ
│   └── web/                  # Next.js フロントエンド (port 3010)
│       ├── app/
│       │   ├── page.tsx      # メイン地図
│       │   └── editor/       # 路線・停留所・線形エディタ
│       ├── components/
│       └── hooks/
├── packages/
│   └── types/                # apps 間共有型定義 (@sendai/types)
├── data/subway/raw/          # 取り込み元の原本（CC BY 4.0・コミット対象）
├── docs/                     # データ出典・仕様メモ
├── commit/                   # 開発記録（PLAN.md 等）
├── schema.sql                # DB スキーマ（db/schema.ts と 1:1）
└── pnpm-workspace.yaml
```

---

## 2. テクノロジースタック

| 層 | 技術 | バージョン |
|---|------|-----------|
| API | Hono + @hono/node-server | ^4 |
| ORM | Drizzle ORM + mysql2 | ^0.43 |
| Web | Next.js (App Router) | ^15 |
| UI | React + MUI | ^19 / ^6 |
| 地図 | React-Leaflet + 地理院タイル | ^5 |
| 言語 | TypeScript | ^5 |
| パッケージ管理 | pnpm workspaces | ^9 |
| DB | MariaDB / MySQL (`sendai_transit`) | 新規 |

### ポート（重要）
Stella v2 がローカルで 3000/3001 を常時使うため、本リポは **3010（web）/ 3011（api）** を使う。
このポートを Stella と共有してはいけない。

---

## 3. ドメイン語彙

Stella の鉄道貨物語彙は、この app では次のように読み替えて実装してある。

| Stella | 本リポ | 意味 |
|--------|--------|------|
| `trains` / 列車 | `trips` / 便 | 1本の運行（地下鉄1列車 / バス1便） |
| `train_timetable` | `trip_timetable` | 便の各停車の時刻 |
| `stations` / 駅 | `stops` / 停留所 | 地下鉄駅・バス停の共通マスタ |
| `line_stations` | `line_stops` | 路線上の停留所並び＋線形上の位置 |
| `lines` | `lines` | 路線（南北線・東西線・バス系統） |
| `line_shapes` | `line_shapes` | 路線の線形 GeoJSON |

`trip_type` は `subway` / `campus_bus` / `shuttle` / `special`。

---

## 4. DB 接続ポリシー

- 接続情報は **環境変数** から取得（`apps/api/.env`、`.env.example` を複製して作る）
- DB は `sendai_transit`。**Stella / ODTI の DB には接続しない**
- 直接クエリは避け、**Drizzle クエリビルダー** を使用。複雑なクエリのみ `db.execute(sql\`...\`)`
- `schema.sql` と `apps/api/src/db/schema.ts` は常に 1:1 で同時に更新する

---

## 5. 時刻値の扱い

- 時刻は **文字列** で保持（`"09:15:00"` — HH:MM:SS）
- 計算時は秒数に変換して比較（`parseTimeToSeconds()`）
- タイムゾーン: **JST (Asia/Tokyo)**

### 日跨ぎ (day) — 時刻表を触るときは必読

`trip_timetable.arrival_day` / `departure_day` = **始発日からの日数**（0 = 始発日）。
比較・整列は必ず **絶対秒 `parseTimeToSeconds(time) + day * 86400`** で行う。

- **day を落とすと `stop_sequence` の再採番が壊れ、停車順が列の先頭に飛ぶ**
- **規則の実装は `services/timetableImport.ts` に一本化**してある。
  `normTime` / `resolveTime` / `resolveStopTimes` / `toAbs` / `resequence` を使い、**規則を再実装しない**
- 24時超え表記（`"25:10"`）は **始発日からの絶対表記**。前の停留所の day に足してはいけない
  （GTFS の `stop_times.arrival_time` も同じ表記なので、そのまま乗る）

### 運行日区分

`trips.day_type` = `daily` / `weekday` / `saturday` / `holiday` / `weekend`（土曜・休日）。
判定は `packages/core/src/serviceCalendar.ts` に一本化する。**規則を再実装しない。**

**「今日の区分」ではなく「その走行インスタンスの始発日の区分」で絞る**
（日をまたぐ終電が始発日の区分を失って消えるため）。

**地下鉄とキャンパスバスで運行日の決まり方が違う。**

| | 運行日 |
|---|---|
| 地下鉄 | 毎日運行。ダイヤが平日／土休に分かれる。**祝日は土休ダイヤ** |
| キャンパスバス | 平日のみ。土日祝・夏季(8/10〜8/14)・年末年始(12/29〜1/3)は運休。ただし **4/29・10/12 は祝日でも運行**（全学授業日） |

祝日と大学の運休ルールは `data/calendar/` に持ち、`calendar:build` で
`calendar.json` にまとめる。静的配信版はバンドルに同梱し、API は同じ JSON をファイルから読む。

---

## 6. エラーハンドリング

`lib/errors.ts` の `serverError` / `badRequest` / `notFound` を使い、
レスポンスの error は `{ name, message }` の統一形式にする。

```typescript
app.get('/api/trips/positions', async (c) => {
  try {
    return c.json({ ok: true, data: await getLivePositions() })
  } catch (e) {
    return serverError(c, e, '[trips/positions]')
  }
})
```

---

## 7. コード品質基準

- **型安全**: `any` 禁止、`unknown` → 型ガードで絞り込み
- **関数**: 単一責任、20行以内を目安
- **コメント**: 複雑な処理に1行コメント（JSDoc は公開 API のみ）
- **UI に長い解説文を書かない**: ヘルプや使い方の説明は画面に出さない。
  ただし本アプリは学生が使うものなので、**操作の入口を示す一言**（空状態の
  「地図の停留所か車両を選んでください」など）は置いてよい

---

## 8. 公開レイヤ `/api/public/v1`（重要）

外部に晒すのは `/api/public/v1/*` だけで、**読み取り専用**。書き込み系をここに生やさないこと。
day 換算・路線色の解決はすべてサーバー側で済ませ、受け取り側に演算させない。

---

## 9. データ出典

出典・ライセンス・取得手順は `docs/DATA_SOURCES.md` に集約する。
**出典を追加・変更したら必ず同ファイルを更新すること**（CC BY 4.0 等の表示義務があるため）。

---

## 10. 開発フロー

```
1. commit/YYYYMMDD_name/PLAN.md 作成
2. PLAN.md レビュー後、実装開始
3. コード変更 → ドキュメント更新（CLAUDE.md / schema.sql / docs/）
4. PR 作成 → マージ
```

- **1ブランチ = 1目的**、main へは PR 経由
- `.env` はコミットしない（`git add .` ではなくファイル指定で add）

---

## 更新履歴

| 日付 | 内容 |
|------|------|
| 2026-09-04 | 初版。Stella v2 の論理部を複製して独立リポジトリ化 |
