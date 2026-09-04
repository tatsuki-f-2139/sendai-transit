# Sendai Transit

仙台市営地下鉄（南北線・東西線）と東北大学キャンパスバスの走行位置を地図表示する Web アプリ。

**公開先: https://tatsuki-f-2139.github.io/sendai-transit/**
（main へ push すると GitHub Actions が自動でデプロイする）

Stella v2（JR貨物 在線表示）の位置計算ロジックを複製して起こした**独立リポジトリ**。
コード・DB・サーバーはすべて分離しており、Stella のテーブルや API には依存しない。

## 構成

| | |
|---|---|
| API | Hono + Drizzle ORM（MariaDB/MySQL `sendai_transit`）— port **3011** |
| Web | Next.js 15 + React-Leaflet + 地理院タイル — port **3010** |
| 共有型 | `packages/types`（`@sendai/types`） |

> ポートは Stella v2（3000/3001）と衝突しないよう 3010/3011 を使う。

## セットアップ

```bash
pnpm install
```

DB を作る（`docker compose up -d` なら初回起動時に `schema.sql` が自動で流れる）:

```bash
docker compose up -d
```

環境変数を用意する:

```bash
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.local.example apps/web/.env.local
```

起動:

```bash
pnpm dev
```

- Web: http://localhost:3010
- API: http://localhost:3011/health

## 位置計算のしくみ

時刻表（`trip_timetable`）と路線の線形（`line_shapes`）から、現在時刻に対応する
線形上の座標を補間して求める。リアルタイムの車両位置フィードには依存しない。

1. `timetableSnapshot` … 時刻表の巨大 JOIN を 10 分キャッシュ
2. `shapeCache` … 線形 GeoJSON のパース結果を 1 時間キャッシュ
3. `tripPosition.calcPositions` … 現在時刻から区間内進捗を出し、線形上に射影（毎回計算）

日をまたぐ便（終電など）は、始発日オフセット別に複数インスタンスとして返る。

## データの取り込み

DB を起動する（stella_v2 の 3307 と分けて 3308 を使う）:

```bash
docker compose up -d
```

仙台市地下鉄の静的オープンデータを取り込む:

```bash
pnpm --filter @sendai/api subway:build    # 原本 → 中間JSON + seed.sql（DB 不要）
pnpm --filter @sendai/api subway:verify   # 在線計算まで通るか検算（DB 不要）
pnpm --filter @sendai/api subway:load     # seed.sql を DB へ（冪等）
```

`subway:verify` は DB を使わずに `calcPositions` を実際に走らせ、
時刻ごとの在線便数と、補間座標が線形に乗っているかを出す。

## データ出典

`docs/DATA_SOURCES.md` を参照。ライセンス表示の義務があるものを含む。

## 開発ポリシー

`CLAUDE.md` を参照。
