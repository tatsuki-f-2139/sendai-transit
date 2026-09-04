// packages/core/src/serviceCalendar.ts — 運行日の判定（平日／土休、キャンパスバスの運休日）
//
// 地下鉄とキャンパスバスで運行日の決まり方が違う。
//
//   地下鉄       … 毎日運行。ダイヤが「平日」と「土曜・休日」に分かれる。祝日は土休ダイヤ
//   キャンパスバス … 平日のみ運行。土日祝と、夏季・年末年始の指定期間は運休。
//                   ただし全学授業日にあたる祝日（4/29・10/12）は運行する
//
// 判定は必ず**その走行インスタンスの始発日**で行う。「今日」で一律に絞ると、
// 日をまたいで走る終電が始発日の区分を失って消える。

/** trips.day_type の値。`weekend` は「土曜・休日ダイヤ」（出典が土曜と休日を1つのダイヤで出すため） */
export type DayType = 'daily' | 'weekday' | 'saturday' | 'holiday' | 'weekend'

/** 地下鉄のダイヤ区分 */
export type SubwayDayType = 'weekday' | 'saturday' | 'holiday'

/** 運行日カレンダー。祝日と、キャンパスバスの運休・特例のルールを持つ */
export interface ServiceCalendar {
  /** 国民の祝日 YYYY-MM-DD */
  holidays: ReadonlySet<string>
  campus: {
    /** 運休期間。[開始, 終了] を MM-DD で。年をまたぐ範囲（12-29〜01-03）も表せる */
    closedRanges: readonly (readonly [string, string])[]
    /** 祝日でも運行する日（MM-DD）。全学授業日にあたる祝日 */
    openOnHolidays: readonly string[]
  }
}

/** カレンダーが無いときの既定。曜日だけで判定する（祝日は考慮されない） */
export const EMPTY_CALENDAR: ServiceCalendar = {
  holidays: new Set<string>(),
  campus: { closedRanges: [], openOnHolidays: [] },
}

/** JSON から ServiceCalendar を作る */
export function createCalendar(data: {
  holidays?: string[]
  campus?: { closedRanges?: [string, string][]; openOnHolidays?: string[] }
}): ServiceCalendar {
  return {
    holidays: new Set(data.holidays ?? []),
    campus: {
      closedRanges: data.campus?.closedRanges ?? [],
      openOnHolidays: data.campus?.openOnHolidays ?? [],
    },
  }
}

/** JST の YYYY-MM-DD を offset 日前にずらして返す */
export function jstDateWithOffset(offset: number): string {
  const ms = Date.now() - offset * 86_400_000
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(ms))
}

/** YYYY-MM-DD の曜日（0=日） */
function dayOfWeek(ymd: string): number {
  return new Date(`${ymd}T00:00:00Z`).getUTCDay()
}

/** MM-DD が [from, to] の範囲に入るか。年をまたぐ範囲（12-29〜01-03）に対応する */
function inRange(md: string, from: string, to: string): boolean {
  return from <= to ? md >= from && md <= to : md >= from || md <= to
}

/**
 * 地下鉄のダイヤ区分。祝日は休日ダイヤ。
 * 祝日データが無い場合は曜日だけで決まる（日曜のみ holiday）。
 */
export function subwayDayType(ymd: string, cal: ServiceCalendar = EMPTY_CALENDAR): SubwayDayType {
  if (cal.holidays.has(ymd)) return 'holiday'
  const dow = dayOfWeek(ymd)
  if (dow === 0) return 'holiday'
  if (dow === 6) return 'saturday'
  return 'weekday'
}

/** キャンパスバスがその日に運行するか */
export function campusRuns(ymd: string, cal: ServiceCalendar = EMPTY_CALENDAR): boolean {
  const dow = dayOfWeek(ymd)
  if (dow === 0 || dow === 6) return false // 土日は運休
  const md = ymd.slice(5) // MM-DD
  // 夏季・年末年始の運休期間
  if (cal.campus.closedRanges.some(([from, to]) => inRange(md, from, to))) return false
  // 祝日は運休。ただし全学授業日にあたる祝日は運行する
  if (cal.holidays.has(ymd) && !cal.campus.openOnHolidays.includes(md)) return false
  return true
}

/** 便が「キャンパスバスの運行日カレンダー」で動くか（地下鉄は別カレンダー） */
export function isCampusTrip(tripType: string | null | undefined): boolean {
  return tripType === 'campus_bus' || tripType === 'shuttle'
}

/**
 * その便が、始発日オフセット offset の日に走るか。
 * @param trip day_type と trip_type（どちらのカレンダーで動くかの判別に使う）
 * @param offset 始発日オフセット（0=今日始発）
 */
export function runsOn(
  trip: { dayType: string | null; tripType?: string | null },
  offset: number,
  cal: ServiceCalendar = EMPTY_CALENDAR,
): boolean {
  if (!trip.dayType || trip.dayType === 'daily') return true
  const ymd = jstDateWithOffset(offset)

  // キャンパスバスは曜日ではなく大学の運行日で決まる（祝日でも授業日なら走る）
  if (isCampusTrip(trip.tripType)) return campusRuns(ymd, cal)

  const actual = subwayDayType(ymd, cal)
  if (trip.dayType === 'weekend') return actual === 'saturday' || actual === 'holiday'
  return trip.dayType === actual
}
