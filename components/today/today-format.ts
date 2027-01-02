// 「今日」の画面の小さな書き方（前日比・上下の色・数の桁区切り・箱の見出しの字）と、更新の帯に渡す項目。
// 書き方は lib/table-format.ts（#200）が main に入ったらそちらに寄せる（③ 計画 12 章の判断 1）。
import { shortDate, todayStatusItem, type TodayStatusItem, type TodayStatusMarket } from '@/lib/today-status'
import type { TodayStageChanges } from '@/lib/today-stage-changes'
import type { TodayConditionsBandInput } from '@/lib/today-conditions'
import type { TodayMlBandInput } from '@/lib/today-ml'

export const MINUS = '−'

/** 前日比: +1.23%／−0.45%／0.00%。無ければ「—」 */
export function formatChangeRate(rate: number | null): string {
  if (rate == null || !Number.isFinite(rate)) return '—'
  const text = Math.abs(rate * 100).toFixed(2)
  return text === '0.00' ? '0.00%' : `${rate > 0 ? '+' : MINUS}${text}%`
}

/** 上は赤・下は青（globals.css の .price-up・.price-down）。0.00% と無いときは色なし */
export function changeRateClass(rate: number | null): string {
  if (rate == null || !Number.isFinite(rate) || formatChangeRate(rate) === '0.00%') return ''
  return rate > 0 ? 'price-up' : 'price-down'
}

export const formatCount = (value: number) => value.toLocaleString('ja-JP')

/** 箱の見出しの右の字。済みの値は「12/29 の値・17:52 済み」（見本の blkHead）、ほかは帯と同じ字 */
export function boxStatusText(item: TodayStatusItem): string {
  return item.kind === 'ok' && item.asOf && !item.text.includes('の値') ? `${shortDate(item.asOf)} の値・${item.text}` : item.text
}

// failedReason：読めなかった所が分かる時の言葉（米国株の株の一覧は本体の DB から読むので、分析用の DB のせいにしない。⑤ U-T1）
export type TodayLoad = { changes: TodayStageChanges | null; failed: boolean; failedReason?: string }

// ML・日経は中身ができるまで「— 準備中」だけ（オーナー 12/30：開発の言葉は出さない。米国株は見本 us の字）。
// 日本株の条件は ② の読み出し（conditions）、ML は ③ の読み出し（ml）を渡せば本当の値（オーナー 1/1）。渡さなければ「— 準備中」のまま
const NONE_REASONS = {
  JP: { conditions: '準備中', ml: '準備中', nikkei: '準備中' },
  US: { conditions: '毎日の当てはめが無い', ml: '米国株は無し' },
} as const

/** 更新の帯（P5）の項目。株価・6 ステージは ① の読み出しの日、日経平均は日本株だけ */
export function todayStatusItems(market: TodayStatusMarket, load: TodayLoad, now: Date, conditions: TodayConditionsBandInput | null = null, ml: TodayMlBandInput | null = null): TodayStatusItem[] {
  const { changes, failed } = load
  const unread = load.failedReason ?? (market === 'US' ? '分析用の DB が読めない' : '読めなかった')
  const reasons = NONE_REASONS[market]
  // 書いている途中の日を見分ける数は日本株だけ渡す（Claude Code の判断：米国株は分析用の DB を丸ごと写して入れ替え、遅れは ② の
  // us.dailyUpdate が決める。銘柄の数も日ごとの揺れが大きく、98% の線で誤って「途中」と出しうる）
  const jpCounts = (latest: number | null | undefined, previous: number | null | undefined) =>
    market === 'JP' ? { latest: latest ?? null, previous: previous ?? null } : null
  const items = [
    todayStatusItem(market, { key: 'price', valueDate: changes?.priceDate ?? null, finishedAt: null, noneReason: failed ? unread : '株価がまだ無い', counts: jpCounts(changes?.priceCount, changes?.previousPriceCount) }, now),
    todayStatusItem(market, { key: 'stage', valueDate: changes?.date ?? null, finishedAt: changes?.computedAt ?? null, noneReason: failed ? unread : '6 ステージがまだ無い', counts: jpCounts(changes?.universeCount, changes?.previousUniverseCount) }, now),
    todayStatusItem(market, market === 'JP' && conditions ? { key: 'conditions', ...conditions } : { key: 'conditions', valueDate: null, finishedAt: null, noneReason: reasons.conditions }, now),
    todayStatusItem(market, market === 'JP' && ml ? { key: 'ml', ...ml } : { key: 'ml', valueDate: null, finishedAt: null, noneReason: reasons.ml }, now),
  ]
  if ('nikkei' in reasons) items.push(todayStatusItem(market, { key: 'nikkei', valueDate: null, finishedAt: null, noneReason: reasons.nikkei }, now))
  return items
}
