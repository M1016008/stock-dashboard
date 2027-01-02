// lib/market-session.ts
// 上の帯の「東証 開場」「NYSE 開場」を決める（表示だけ。データの鮮度の判定には使わない）。
// 休場日は今あるカレンダー（lib/server/jp-market-calendar.ts・lib/server/us-data-freshness.ts）をそのまま使う。
// 米国の短縮取引（13:00 ET まで）は 7/3・感謝祭の翌日・12/24。その日が休場や土日に当たる年は短縮取引にしない。

import { jpMarketClosureReason } from '@/lib/server/jp-market-calendar'
import { usMarketClosureReason } from '@/lib/server/us-data-freshness'

export type MarketSessionState = 'open' | 'closed' | 'holiday' | 'break'

export interface MarketSession {
  state: MarketSessionState
  /** 帯に出す 2〜4 文字（開場・閉場・休場・昼休み・開場 短縮） */
  label: string
  /** 押さえで出す説明（休場の理由・短縮の終わりの時刻） */
  note: string | null
}

const TSE_OPEN = 9 * 60
const TSE_CLOSE = 15 * 60 + 30
const TSE_LUNCH_START = 11 * 60 + 30
const TSE_LUNCH_END = 12 * 60 + 30
const NYSE_OPEN = 9 * 60 + 30
const NYSE_CLOSE = 16 * 60
const NYSE_EARLY_CLOSE = 13 * 60

function zonedParts(now: Date, timeZone: string): { date: string; minuteOfDay: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return { date: `${value('year')}-${value('month')}-${value('day')}`, minuteOfDay: Number(value('hour')) * 60 + Number(value('minute')) }
}

function jpHolidayNote(reason: string): string {
  if (reason === 'weekend') return '土日'
  if (reason === 'Japanese national holiday') return '祝日'
  return '年末年始の休み'
}

/** 米国の短縮取引の日か（休場・土日に当たる年は短縮にしない） */
export function isUsEarlyCloseDate(date: string): boolean {
  const year = Number(date.slice(0, 4))
  const first = new Date(Date.UTC(year, 10, 1))
  const thanksgiving = 1 + ((4 - first.getUTCDay() + 7) % 7) + 21
  const candidates = [`${year}-07-03`, `${year}-11-${String(thanksgiving + 1).padStart(2, '0')}`, `${year}-12-24`]
  return candidates.includes(date) && usMarketClosureReason(date) === null
}

export function tseSession(now: Date): MarketSession {
  const { date, minuteOfDay } = zonedParts(now, 'Asia/Tokyo')
  const reason = jpMarketClosureReason(date)
  if (reason) return { state: 'holiday', label: '休場', note: `休場日（${jpHolidayNote(reason)}）` }
  if (minuteOfDay < TSE_OPEN || minuteOfDay >= TSE_CLOSE) return { state: 'closed', label: '閉場', note: null }
  if (minuteOfDay >= TSE_LUNCH_START && minuteOfDay < TSE_LUNCH_END) {
    return { state: 'break', label: '昼休み', note: '昼休み（11:30〜12:30）' }
  }
  return { state: 'open', label: '開場', note: null }
}

export function nyseSession(now: Date): MarketSession {
  const { date, minuteOfDay } = zonedParts(now, 'America/New_York')
  const reason = usMarketClosureReason(date)
  if (reason) return { state: 'holiday', label: '休場', note: reason === 'weekend' ? '休場日（土日）' : '休場日（米国の祝日）' }
  const early = isUsEarlyCloseDate(date)
  const close = early ? NYSE_EARLY_CLOSE : NYSE_CLOSE
  if (minuteOfDay >= NYSE_OPEN && minuteOfDay < close) {
    return early ? { state: 'open', label: '開場 短縮', note: '短縮取引（13:00 ET まで）' } : { state: 'open', label: '開場', note: null }
  }
  return { state: 'closed', label: '閉場', note: early ? '短縮取引の日（13:00 ET まで）' : null }
}

/** 商品 ETF は東証か NYSE のどちらかが開いていれば開場。どちらも開いていず東証が昼休みなら昼休み */
export function commoditySession(now: Date): MarketSession {
  const tse = tseSession(now)
  const nyse = nyseSession(now)
  if (tse.state === 'open') return tse
  if (nyse.state === 'open') return nyse
  if (tse.state === 'break') return tse
  return { state: 'closed', label: '閉場', note: null }
}
