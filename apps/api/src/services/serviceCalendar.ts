// apps/api/src/services/serviceCalendar.ts — 運行日区分（平日／土曜／日曜・祝日）の判定
//
// 地下鉄もキャンパスバスも「平日ダイヤ／土曜ダイヤ／休日ダイヤ」で時刻表が分かれる。
// trips.day_type がその区分で、在線計算は**便の始発日**の区分と突き合わせて絞る。
// 「今日の区分」で一律に絞ると、日をまたいで走る終電が始発日の区分を失って消える。
//
// 祝日・大学の休業期間はここでは扱わない（曜日のみ）。
// 祝日カレンダー・学年暦の例外は service_exceptions テーブルで上書きする（次フェーズ）。

/**
 * trips.day_type の値。
 * `weekend` は「土曜・休日ダイヤ」。仙台市地下鉄の出典が土曜と休日を1つのダイヤで出しているため、
 * saturday / holiday の両方に一致する区分として用意している。
 */
export type DayType = 'daily' | 'weekday' | 'saturday' | 'holiday' | 'weekend'

/** JST の YYYY-MM-DD を offset 日前にずらして返す */
export function jstDateWithOffset(offset: number): string {
  const ms = Date.now() - offset * 86_400_000
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ms))
}

/** YYYY-MM-DD の曜日から区分を返す。日曜は holiday 扱い */
export function dayTypeOf(ymd: string): Exclude<DayType, 'daily'> {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay() // 0=日
  if (dow === 0) return 'holiday'
  if (dow === 6) return 'saturday'
  return 'weekday'
}

/** 始発日オフセット（0=今日始発）に対応する区分 */
export function dayTypeForOffset(offset: number): Exclude<DayType, 'daily'> {
  return dayTypeOf(jstDateWithOffset(offset))
}

/** 便の day_type が、その始発日に走るものか */
export function runsOn(dayType: string | null, offset: number): boolean {
  if (!dayType || dayType === 'daily') return true
  const actual = dayTypeForOffset(offset)
  if (dayType === 'weekend') return actual === 'saturday' || actual === 'holiday'
  return dayType === actual
}
