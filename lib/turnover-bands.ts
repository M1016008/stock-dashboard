// 売買代金 (直近 20 営業日の「終値 × 出来高」の平均) の区切り。ダッシュボードの売買候補と「銘柄を探す」で使う。
// 区切りは 2026-12-16 にオーナーが分布 (日本株 4,290・米国株 11,558 銘柄) を見て決めた。
// 範囲は [min, max) で、max が null なら上限なし。下の市場の最低額に届かない候補は「すべて」にも入らない。

export type TurnoverMarket = 'JP' | 'US'

export type TurnoverRange = { min: number; max: number | null }

export type TurnoverSelection = TurnoverRange & {
  /** URL に載せる値。決まった区切りは id、自分で設定した範囲は「min-max」(円・ドル) */
  id: string
  label: string
  custom: boolean
}

export type TurnoverCounts = {
  /** 売買代金で絞る前の候補の数 */
  total: number
  /** 決まった区切りごとの候補の数 */
  bands: Record<string, number>
  /** いま選んでいる範囲の候補の数 */
  selected: number
}

export const TURNOVER_DEFAULT_ID = 'all'

export const TURNOVER_PARAM: Record<TurnoverMarket, string> = { JP: 'jpTurnover', US: 'usTurnover' }

export const TURNOVER_BANDS: Record<TurnoverMarket, readonly TurnoverSelection[]> = {
  JP: [
    { id: 'all', label: '1億円以上（すべて）', min: 1e8, max: null, custom: false },
    { id: '100oku', label: '100億円〜', min: 1e10, max: null, custom: false },
    { id: '10oku', label: '10億〜100億円', min: 1e9, max: 1e10, custom: false },
    { id: '1oku', label: '1億〜10億円', min: 1e8, max: 1e9, custom: false },
  ],
  US: [
    { id: 'all', label: '$1M以上（すべて）', min: 1e6, max: null, custom: false },
    { id: '1b', label: '$1B〜', min: 1e9, max: null, custom: false },
    { id: '100m', label: '$100M〜$1B', min: 1e8, max: 1e9, custom: false },
    { id: '10m', label: '$10M〜$100M', min: 1e7, max: 1e8, custom: false },
    { id: '1m', label: '$1M〜$10M', min: 1e6, max: 1e7, custom: false },
  ],
}

/** 自分で設定する範囲の入力の単位 (日本株は億円、米国株は 100 万ドル) */
export const TURNOVER_INPUT_UNIT: Record<TurnoverMarket, { value: number; label: string }> = {
  JP: { value: 1e8, label: '億円' },
  US: { value: 1e6, label: '$M' },
}

const CUSTOM_PATTERN = /^(\d{1,15})-(\d{0,15})$/

export function formatTurnover(market: TurnoverMarket, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '-'
  if (market === 'US') {
    if (value >= 1e9) return `$${(value / 1e9).toFixed(1)}B`
    if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`
    return `$${Math.round(value / 1e3).toLocaleString('en-US')}K`
  }
  if (value >= 1e12) return `${(value / 1e12).toFixed(1)}兆`
  if (value >= 1e10) return `${Math.round(value / 1e8).toLocaleString('ja-JP')}億`
  if (value >= 1e8) return `${(value / 1e8).toFixed(1)}億`
  return `${Math.round(value / 1e4).toLocaleString('ja-JP')}万`
}

export function customTurnoverSelection(market: TurnoverMarket, min: number, max: number | null): TurnoverSelection {
  const id = `${min}-${max ?? ''}`
  const label = max == null
    ? `${formatTurnover(market, min)}〜`
    : `${formatTurnover(market, min)}〜${formatTurnover(market, max)}`
  return { id, label, min, max, custom: true }
}

/** 自分で設定する範囲の入力 (億円・$M) を URL の値 (円・ドルの「min-max」) にする。読めないときは null */
export function customTurnoverIdFromInput(market: TurnoverMarket, minText: string, maxText: string): string | null {
  const unit = TURNOVER_INPUT_UNIT[market].value
  const min = minText.trim() === '' ? 0 : Number(minText)
  const max = maxText.trim() === '' ? null : Number(maxText)
  if (!Number.isFinite(min) || min < 0 || (max != null && !Number.isFinite(max))) return null
  const minValue = Math.round(min * unit)
  const maxValue = max == null ? null : Math.round(max * unit)
  if (maxValue != null && maxValue <= minValue) return null
  const id = `${minValue}-${maxValue ?? ''}`
  // URL で読めない値 (15 桁を超える・Infinity) は、黙って「すべて」に戻らないよう、ここで誤りにする
  return parseTurnoverSelection(market, id).id === id ? id : null
}

/** URL の値を読む。無い・読めない値は「すべて」にする (黙って別の範囲にはしない) */
export function parseTurnoverSelection(
  market: TurnoverMarket,
  raw: string | string[] | null | undefined,
): TurnoverSelection {
  const bands = TURNOVER_BANDS[market]
  const fallback = bands[0]
  if (typeof raw !== 'string') return fallback
  const fixed = bands.find((band) => band.id === raw)
  if (fixed) return fixed
  const match = CUSTOM_PATTERN.exec(raw)
  if (!match) return fallback
  const min = Number(match[1])
  const max = match[2] ? Number(match[2]) : null
  if (!Number.isSafeInteger(min) || (max != null && (!Number.isSafeInteger(max) || max <= min))) return fallback
  return customTurnoverSelection(market, min, max)
}

export function inTurnoverRange(value: number | null | undefined, range: TurnoverRange): boolean {
  return value != null
    && Number.isFinite(value)
    && value >= range.min
    && (range.max == null || value < range.max)
}

export function countTurnoverBands(
  market: TurnoverMarket,
  values: ReadonlyArray<number | null>,
  selection: TurnoverRange,
): TurnoverCounts {
  const bands: Record<string, number> = {}
  for (const band of TURNOVER_BANDS[market]) {
    bands[band.id] = values.filter((value) => inTurnoverRange(value, band)).length
  }
  return {
    total: values.length,
    bands,
    selected: values.filter((value) => inTurnoverRange(value, selection)).length,
  }
}
