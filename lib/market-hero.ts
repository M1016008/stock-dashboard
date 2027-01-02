// lib/market-hero.ts
// マーケットの画面の一番上「今日の市場」の箱（見本 05-market-v2、M3）の小さな決まり。DB を読まない。
// 日本株・米国株で同じ形の値を受け取る（米国株は M4 で同じ部品を使う）。値は観測で、「強い・弱い」の言葉は出さない（オーナー 1/1）。

import type { StageDistributionAxis } from '@/lib/stage-distribution'
import { MARKET_AXIS_LABELS, stageShares } from '@/lib/market-page'
import type { MarketTodayBody, MarketTodayMaKey } from '@/lib/market-today'

/** 6 本の線の並び（6 桁の字の順：日A 日B 週A 週B 月A 月B） */
export const MARKET_HERO_AXES: readonly StageDistributionAxis[] = ['DA', 'DB', 'WA', 'WB', 'MA', 'MB']

/** 6 ステージの帯の中に「2 9%」と書くのに要る割合。これより狭い所は帯に書かず、下の表だけに出す（オーナー 1/1：390 で切れた） */
export const MARKET_HERO_BAND_LABEL_MIN_SHARE = 0.15

export type MarketHeroStageAxis = {
  axis: StageDistributionAxis
  /** ステージ 1〜6 の銘柄数（決まらない銘柄は入らない） */
  today: number[]
  /** 5 営業日前の同じ数。無ければ null */
  week: number[] | null
}

export type MarketHeroAxisRow = {
  axis: StageDistributionAxis
  label: string
  /** 上昇（1）の割合 − 下降（4）の割合（0〜1 の単位） */
  spread: number | null
  spreadWeekChange: number | null
}

export function marketHeroAxisRows(axes: readonly MarketHeroStageAxis[]): MarketHeroAxisRow[] {
  return axes.map((row) => {
    const now = stageShares({ stages: row.today })
    const week = row.week ? stageShares({ stages: row.week }) : null
    const spread = now ? now.up - now.down : null
    const weekSpread = week ? week.up - week.down : null
    return {
      axis: row.axis,
      label: MARKET_AXIS_LABELS[row.axis],
      spread,
      spreadWeekChange: spread != null && weekSpread != null ? spread - weekSpread : null,
    }
  })
}

/**
 * 6 本の線ごとのステージ 1〜6 の数。線ごとに数える（ある線が決まらない銘柄も、ほかの線では数える。
 * 6 ステージの分布の作り方 lib/stage-distribution.ts の add と同じ。Codex M3〜M6 1 周目）。1〜6 以外・null は数えない
 */
export function countStagesByAxis(rows: readonly (readonly (number | null)[])[]): number[][] {
  const result = MARKET_HERO_AXES.map(() => [0, 0, 0, 0, 0, 0])
  for (const stages of rows) {
    for (let index = 0; index < 6; index += 1) {
      const stage = stages[index]
      if (stage != null && Number.isInteger(stage) && stage >= 1 && stage <= 6) result[index][stage - 1] += 1
    }
  }
  return result
}

export type MarketIndexPoint = { date: string; close: number }

export type MarketIndexTile = {
  code: string
  label: string
  /** いちばん新しい終値と日。無ければ null */
  last: MarketIndexPoint | null
  /** 前の営業日からの %。前の営業日の値が無ければ null（古い日と比べない。オーナー 1/1） */
  changePercent: number | null
  /** 前の営業日の値が無いとき、その日（画面に「前の営業日（…）の値が無い」と出す） */
  missingPreviousDate: string | null
  /** 小さい線に使う点（古い順、最大 21） */
  series: MarketIndexPoint[]
}

/** 指数の 1 枚。点は日付の順に並べ直し、終値の無い点・0 以下の点は外す */
/**
 * previousTradingDate は休場を除いた前の営業日（日本株 getPreviousJpTradingDate・米国株 getPreviousUsTradingDate）。
 * 渡さないときは前の点と比べる（試験だけ）
 */
export function marketIndexTile(
  code: string,
  label: string,
  points: readonly { date: string; close: number | null }[],
  previousTradingDate?: (date: string) => string | null,
): MarketIndexTile {
  const series = points
    .filter((point): point is MarketIndexPoint => point.close != null && Number.isFinite(point.close) && point.close > 0)
    .map((point) => ({ date: point.date, close: Number(point.close) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(-21)
  const last = series.at(-1) ?? null
  const expected = last && previousTradingDate ? previousTradingDate(last.date) : null
  const candidate = series.at(-2) ?? null
  const before = candidate && (!previousTradingDate || candidate.date === expected) ? candidate : null
  return {
    code,
    label,
    last,
    changePercent: last && before ? (last.close / before.close - 1) * 100 : null,
    missingPreviousDate: last && !before && expected ? expected : null,
    series,
  }
}

/** 小さい線の SVG の path（幅 width・高さ height の中に、最小〜最大で伸ばす）。点が 2 つ未満なら null */
export function sparklinePath(values: readonly number[], width: number, height: number): string | null {
  if (values.length < 2) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  return values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * width
      const y = height - ((value - min) / span) * height
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
}

/** 準備中の 1 行に並べる物 */
export type MarketPendingItem = { label: string; reason: string }

export type MarketHeroMaShare = { label: string; today: number | null; previousDay: number | null; base: number | null }

const JP_MA_LABELS: Record<MarketTodayMaKey, string> = { ma_5: '5 日線', ma_25: '25 日線', ma_75: '75 日線', ma_150: '150 日線', ma_300: '300 日線' }

/** 日本株の今日の数（MarketTodayBody）から、箱の線より上の割合の行を作る */
export function jpHeroMaRows(body: Pick<MarketTodayBody, 'aboveMa'>): MarketHeroMaShare[] {
  return (Object.keys(JP_MA_LABELS) as MarketTodayMaKey[]).map((key) => {
    const row = body.aboveMa[key]
    return { label: JP_MA_LABELS[key], today: row.today.share, previousDay: row.previousDay?.share ?? null, base: row.base?.share ?? null }
  })
}

/**
 * 日本株の準備中の物（画面の一番下の 1 行）。画面に出す字なので開発の言葉は使わない。
 * TOPIX・グロース250 は indices_daily から出すので入れない（オーナー 1/1）。業種の色の表は M6 で出した。推移の図は、作るまでここに残す
 */
/** 推移の図の準備中の名前（図を出した日は、準備中の 1 行から外す） */
export const MARKET_TREND_PENDING_LABEL = '割合・騰落ライン・6 ステージの推移の図'

export const JP_MARKET_PENDING: readonly MarketPendingItem[] = [
  { label: '日経平均', reason: '公式データの取り込み待ち' },
  { label: MARKET_TREND_PENDING_LABEL, reason: '推移には毎日の記録が要る。記録はまだ無い' },
]

/** 米国株の準備中の物（M4）。業種は分け方を決めてから、推移の図は毎日の記録ができてから */
export const US_MARKET_PENDING: readonly MarketPendingItem[] = [
  { label: '業種ごとの 6 ステージ', reason: '米国株の業種の分け方を決めてから出す' },
  { label: MARKET_TREND_PENDING_LABEL, reason: '推移には毎日の記録が要る。記録はまだ無い' },
]
