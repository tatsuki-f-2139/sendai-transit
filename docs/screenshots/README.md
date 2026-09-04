# スクリーンショット

提出スライド用の画面キャプチャ。**スマートフォン表示（390×844・2倍解像度）**で撮っている。

| ファイル | 内容 |
|----------|------|
| `01-map-mobile.png` | 地図の初期表示。地下鉄とキャンパスバスを1画面に。車両は進行方向を向いた矢印 |
| `02-stop-timetable-mobile.png` | 停留所をタップしたときの発車時刻表（「臨時」「終点」の印付き） |
| `03-trip-route-mobile.png` | 車両をタップしたときの経路ハイライトと、停留所に出る到着時刻 |
| `04-trip-timetable-mobile.png` | 選んだ便の時刻表（発時刻のみ・終点バッジ） |

## 撮り直す手順

平日の日中（バスと地下鉄が両方走っている時間帯）に撮ること。土日祝はキャンパスバスが運休で
地下鉄しか映らない。

```bash
# 1) 静的版を作って配信する
pnpm --filter @sendai/api bundle
pnpm --filter @sendai/web build:static
python -m http.server 3020 --bind 127.0.0.1 --directory apps/web/out
```

2) ヘッドレス Chrome を DevTools プロトコルで動かして撮る。
   `--user-data-dir` を毎回変え、`Emulation.setDeviceMetricsOverride` で
   `width:390, height:844, deviceScaleFactor:2, mobile:true` を指定する。
   停留所・車両の選択は `.leaflet-marker-icon` に click イベントを送って行う
   （SVG を含む要素が車両、含まない要素が停留所のピン）。

> `out/` を配信ディレクトリにしたまま `build:static` を再実行すると、
> Windows では `EBUSY` でビルドが壊れる。配信を止めてからビルドすること。
