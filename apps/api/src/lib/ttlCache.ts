// apps/api/src/lib/ttlCache.ts — TTL 付きメモリキャッシュ（単一飛行つき）
//
// pm2 は fork モード・1インスタンスで動いているため、モジュールスコープの値が
// そのまま「全リクエスト共有のキャッシュ」になる。
// ⚠️ pm2 を cluster モードにするとワーカーごとに別メモリになり、この前提が崩れる
//    （外部 API への負荷がワーカー数倍になる）。スケールさせるときは共有ストアが要る。
//
// 単一飛行(single-flight): 期限切れの瞬間に N 本の同時リクエストが来ても、
// 実際の取得は 1 回だけ走り、残りは同じ Promise を待つ。これが無いと
// キャッシュが切れるたびに同時アクセス数ぶんの取得が飛ぶ。

export interface TtlCacheOptions {
  /** 有効期限（ミリ秒） */
  ttlMs: number
  /**
   * 取得に失敗したとき、期限切れの古い値を返し続けるか。
   * 外部 API が落ちても表示を壊さないために使う（stale-on-error）。
   */
  serveStaleOnError?: boolean
  /** ログに出す名前 */
  label?: string
}

export interface CacheStats {
  /** 最後に取得へ成功した時刻（epoch ms）。未取得なら null */
  fetchedAt: number | null
  /** 保持している値が期限切れか */
  stale: boolean
  /** 直近の取得が失敗しているか */
  failing: boolean
}

/**
 * 1つの値を TTL で保持するキャッシュ。
 *
 * @example
 * const cache = new TtlCache(() => loadHeavyThing(), { ttlMs: 600_000 })
 * const value = await cache.get()
 */
export class TtlCache<T> {
  private value: T | undefined
  private fetchedAt: number | null = null
  private inFlight: Promise<T> | null = null
  private failing = false

  constructor(
    private readonly loader: () => Promise<T>,
    private readonly opts: TtlCacheOptions,
  ) {}

  /** 期限内ならキャッシュを返し、切れていれば取得し直す */
  async get(): Promise<T> {
    const fresh = this.fetchedAt != null && Date.now() - this.fetchedAt < this.opts.ttlMs
    if (fresh && this.value !== undefined) return this.value

    // 単一飛行: 既に誰かが取得中なら、その結果に相乗りする
    if (this.inFlight) return this.inFlight

    this.inFlight = this.loader()
      .then((v) => {
        this.value = v
        this.fetchedAt = Date.now()
        this.failing = false
        return v
      })
      .catch((e) => {
        this.failing = true
        // 期限切れでも直近の成功値があればそれを使い続ける
        if (this.opts.serveStaleOnError && this.value !== undefined) {
          const ageSec = Math.round((Date.now() - (this.fetchedAt ?? 0)) / 1000)
          console.error(
            `[${this.opts.label ?? 'cache'}] 取得に失敗。${ageSec}秒前のデータを継続使用します:`,
            e instanceof Error ? e.message : e,
          )
          return this.value
        }
        throw e
      })
      .finally(() => {
        this.inFlight = null
      })

    return this.inFlight
  }

  /** 次の get() で必ず取得し直させる */
  invalidate(): void {
    this.fetchedAt = null
  }

  stats(): CacheStats {
    return {
      fetchedAt: this.fetchedAt,
      stale: this.fetchedAt == null || Date.now() - this.fetchedAt >= this.opts.ttlMs,
      failing: this.failing,
    }
  }
}
