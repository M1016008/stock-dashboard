// ウォッチリストの更新の帯（WL2）の項目。「今日」と同じ帯（components/today/TodayStatusBand.tsx・lib/today-status.ts）に渡す。
// 値の日は GET /api/watchlist/changes と同じ読み出し（lib/server/watchlist-changes.ts）の sources から取る。
// 日本株は 5 つ、米国株は案 B で 3 つ（条件・ML は米国株に無いので帯から外し、理由は表の上の 1 行に出す。⑤-18・⑤-27）。
import { todayStatusItem, type TodayStatusItem } from '@/lib/today-status'
import type { WatchlistChangesResult } from '@/lib/watchlist-changes'

const EARNINGS_NONE: Record<string, string> = {
  stale: '予定の取り込みが古い',
  range_uncovered: '予定の範囲が足りない',
  no_run: 'まだ取り込んでいない',
  no_trade_date: '取引日が無い',
}

export function watchlistStatusItems(result: Pick<WatchlistChangesResult, 'market' | 'sources'>, now: Date): TodayStatusItem[] {
  const { market, sources } = result
  const items = [
    todayStatusItem(market, { key: 'price', valueDate: sources.price.valueDate, finishedAt: null, noneReason: '株価が無い' }, now),
    todayStatusItem(market, { key: 'stage', valueDate: sources.stage.valueDate, finishedAt: sources.stage.finishedAt, noneReason: '6ステージが無い' }, now),
  ]
  if (market === 'JP') {
    items.push(todayStatusItem(market, {
      key: 'conditions',
      valueDate: sources.conditions.valueDate,
      finishedAt: null,
      noneReason: sources.conditions.reason === 'no_definitions' ? '毎日当てはめている条件が無い' : 'まだ済んだ当てはめが無い',
    }, now))
  }
  const earningsNone = sources.earnings.status === 'unavailable'
    ? EARNINGS_NONE[sources.earnings.reason ?? ''] ?? '予定を確かめられない'
    : sources.earnings.status === 'not_run' ? 'まだ取り込んでいない' : '済んだ取り込みが無い'
  items.push(todayStatusItem(market, {
    key: 'earnings',
    valueDate: sources.earnings.status === 'unavailable' ? null : sources.earnings.valueDate,
    finishedAt: sources.earnings.finishedAt,
    noneReason: earningsNone,
  }, now))
  if (market === 'JP') {
    // ML の確率は T5a（#202）・T5b（#205）の表が入るまで無い。WL3 で読む
    items.push(todayStatusItem(market, { key: 'ml', valueDate: null, finishedAt: null, noneReason: '表がまだ無い' }, now))
  }
  return items
}
