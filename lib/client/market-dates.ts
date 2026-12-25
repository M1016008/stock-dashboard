'use client'

import { useEffect, useState } from 'react'
import type { MarketDateOption } from '@/components/ui/MarketDateCalendar'

export type MarketDatesQuery = {
  market: 'jp' | 'us'
  kind?: 'snapshot' | 'dashboard' | 'backtest'
  limit?: number
  horizon?: number
}

/** 選べる日付の API（/api/market-dates）の URL。 */
export function marketDatesUrl({ market, kind = 'snapshot', limit, horizon }: MarketDatesQuery): string {
  const params = new URLSearchParams({ market, kind })
  if (limit != null) params.set('limit', String(limit))
  if (horizon != null) params.set('horizon', String(horizon))
  return `/api/market-dates?${params.toString()}`
}

/** 画面を開いたときに 1 回だけ、選べる日付を新しい順で読む。失敗したときは空のまま。 */
export function useMarketDates(query: MarketDatesQuery): MarketDateOption[] {
  const url = marketDatesUrl(query)
  const [dates, setDates] = useState<MarketDateOption[]>([])
  useEffect(() => {
    const controller = new AbortController()
    fetch(url, { cache: 'no-store', signal: controller.signal })
      .then((response) => response.json())
      .then((payload: { dates?: MarketDateOption[] }) => setDates(Array.isArray(payload.dates) ? payload.dates : []))
      .catch(() => { /* 日付が読めなくても画面は最新日で動く */ })
    return () => controller.abort()
  }, [url])
  return dates
}
