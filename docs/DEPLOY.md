# 配信方式の検討 — 無料サービスだけで回す

調査日: 2026-09-04

## 結論 — **GitHub Pages で公開済み**

**https://tatsuki-f-2139.github.io/sendai-transit/**

静的ホスティングだけで成立する。サーバも DB も要らない。
main へ push すると `.github/workflows/pages.yml` が
「出典 → バンドル → 静的書き出し → Pages」を回して自動でデプロイする。

リポジトリは **private のまま**、**サイトだけ公開**という構成
（Pages の `public: true`。Pages を private リポジトリで使うには GitHub Pro 以上が要る）。
無料枠だけで済ませたい場合は public にするか、**Cloudflare Pages**（private 対応・無料）に移す。
配信するものは同じ静的ファイルなので、下の設計はホスティング先を問わず変わらない。

理由は単純で、このアプリには**リアルタイムの入力が無い**から。
走行位置は「時刻表 × 経路の線形 × 現在時刻」の純粋な関数で、
仙台市地下鉄にも東北大キャンパスバスにも車両位置のフィードは存在しない
（`DATA_SOURCES.md` §1.1）。つまり**サーバで計算する必然性がそもそも無い**。
DB は取り込み時の検証・編集用であって、閲覧者に見せるために動かす必要はない。

## 今のままでは動かない理由

| 層 | 現状 | GitHub Pages |
|----|------|--------------|
| Web | Next.js（dev/SSR） | 静的ファイルのみ。Node は動かない |
| API | Hono（Node, :3011） | 動かない |
| DB | MariaDB | 動かない |

## 成立することの裏付け（実測）

配信用に圧縮したバンドルを試作して測った値。

| 項目 | 値 |
|------|-----|
| 全データ（地下鉄 1,046便＋バス 179便＝**16,674停車**、線形16本、停留所48） | **175KB / gzip 13KB** |
| 線形の点数（Douglas-Peucker 5m 簡約） | 8,363点 → **642点** |
| 中間JSONをそのまま置いた場合（参考） | 1,759KB / gzip 164KB |

gzip 13KB は画像1枚より軽い。初回に1回読めば、以後の描画はすべてブラウザ内で完結する。
`calcPositions` は 1,225便ぶん回しても数ミリ秒なので、毎秒更新でも問題ない。

## 構成

```
出典（オープンデータ / My Maps KML / 公式PDF）
   ↓  scripts/*/build.ts   … DB不要。名寄せ・線上位置の射影・日跨ぎの解決・検証
   ↓  scripts/*/verify.ts  … calcPositions を実走させて検算
静的バンドル  apps/web/public/data/*.json（gzip 13KB）
   ↓  Cloudflare Pages（private リポジトリを直接ビルド）／または GitHub Actions
静的ホスティング
   ↓  ブラウザが毎秒 calcPositions を回して現在位置を描く
```

DB は**取り込みの検証と編集のためにローカルでだけ**使う。公開経路には登場しない。

## 移行 — **実装済み**

| # | 作業 | 状況 |
|---|------|------|
| 1 | `calcPositions` / `serviceCalendar` / `geo` を `packages/core` へ移し、API と Web で同じコードを使う | 完了 |
| 2 | `pnpm --filter @sendai/api bundle` で `apps/web/public/data/bundle.json` を生成 | 完了 |
| 3 | Web を「バンドルを読んでブラウザで計算」に切り替え（地図・一覧・時刻照会すべて API 不要） | 完了 |
| 4 | `next.config.ts` に静的書き出しモード（`NEXT_PUBLIC_STATIC=1` で `output: 'export'`） | 完了 |
| 5 | ホスティングへの接続 | **完了**（GitHub Pages。`.github/workflows/pages.yml`） |
| 6 | `/editor` は API が要るのでローカル専用。静的版ではヘッダのリンクを出さない | 完了 |

### 手順

```bash
pnpm --filter @sendai/api subway:build      # 出典 → 中間JSON
pnpm --filter @sendai/api campusbus:build
pnpm --filter @sendai/api bundle            # → apps/web/public/data/bundle.json
pnpm --filter @sendai/web build:static      # → apps/web/out/
```

`apps/web/out/` をそのまま静的ホスティングに置けば動く（API も DB も不要）。

### 実測（静的版）

| 項目 | 値 |
|------|-----|
| `bundle.json` | 215KB（gzip **14KB**） |
| `out/` 全体 | 1.8MB |
| 動作確認 | ローカル配信で 20便が在線表示。コンソールエラー無し。地図・在線一覧・時刻照会すべて動作 |

### Cloudflare Pages の設定値

| 項目 | 値 |
|------|-----|
| ビルドコマンド | `pnpm --filter @sendai/api subway:build && pnpm --filter @sendai/api campusbus:build && pnpm --filter @sendai/api bundle && pnpm --filter @sendai/web build:static` |
| 出力ディレクトリ | `apps/web/out` |
| 環境変数 | `NEXT_PUBLIC_STATIC=1` |

> バンドル生成に DB は不要（`data/*/raw` の原本から作る）ので、CI 上で DB を立てる必要はない。

## トレードオフ

**できなくなること**
- ブラウザからのデータ編集（`/editor`）。→ データはリポジトリで管理し（data-as-code）、
  ローカルで `build` → `verify` → コミット → CI がデプロイ、という流れにする
- サーバ側での動的な問い合わせ（全件をクライアントに渡すので、データが数十MB規模になったら破綻する）

**得られること**
- ランニングコスト 0・障害点なし・スリープしない（無料PaaSにありがちな「初回アクセスが30秒」が無い）
- 再現性。誰が clone しても同じ手順で同じ地図が出る
- 個人開発・GitHub管理という条件と自然に噛み合う

## 代替案（サーバが要るようになった場合）

| 方式 | 無料枠 | 向き |
|------|--------|------|
| **Cloudflare Pages + Workers + D1** | Pages は private リポジトリ可・帯域無制限、Workers 10万req/日、D1 5GB | **本構成の第一候補。** 静的配信も API も無料で持てる。将来 GTFS-RT のプロキシにも使える |
| Vercel Hobby | 個人・非商用のみ | サーバーレス関数は使えるが DB は外部が必要 |
| Render / Fly.io | 無料枠は制限・スリープあり | 初回アクセスが遅くなるのでデモ向きではない |
| Supabase | Postgres 無料枠 | 非アクティブで一時停止される点に注意 |

将来 GTFS-RT（仙台市営バス）を足す場合、配信元が CORS を許可していなければ
静的サイトからは直接叩けない。そのときだけ Cloudflare Workers の無料枠でプロキシを置く。

## 注意点

- GitHub Pages は**公開リポジトリなら無料**。本リポジトリは private だが、Pro 相当のプランで有効化できている
- GitHub Pages を使う場合の URL は `https://<user>.github.io/<repo>/` なので `basePath` の設定が必須。
  Cloudflare Pages は独自サブドメイン（`<project>.pages.dev`）のルート配信なので `basePath` 不要
- Pages の制限: 1サイト 1GB、帯域 100GB/月、ビルド 10回/時。この規模では余裕
- 地理院タイルと仙台市オープンデータの**出典表示は静的版でも必須**（地図の attribution に実装済み）
