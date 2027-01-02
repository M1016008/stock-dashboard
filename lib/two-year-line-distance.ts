// 24か月足の「確定ラインとの距離」の絞り込み（条件検索の 2 年足の欄、日本株・米国株）。
// 値は latestConfirmed.distancePct（結果の「確定ライン比」と同じ値）を、丸める前のまま使う。
// マイナスは線の下、プラスは線の上。境目（下限・上限ちょうど）は含める。
// 画面とサーバーの両方から読む。定期処理の道具（scripts）からは読まない。
import type { TwoYearLineFilter } from '@/lib/two-year-line-registry'

export const TWO_YEAR_DISTANCE_PARAMS = { min: 'twoYearDistMin', max: 'twoYearDistMax' } as const

/** すぐ押せるボタン。線ちょうど（0%）は「線の下」「線の上」のどちらにも入る */
export const TWO_YEAR_DISTANCE_PRESETS: ReadonlyArray<{ label: string; min: string; max: string }> = [
  { label: '線の下 5% 以内', min: '-5', max: '0' },
  { label: '線の上下 3% 以内', min: '-3', max: '3' },
  { label: '線の上下 5% 以内', min: '-5', max: '5' },
  { label: '線の上 5% 以内', min: '0', max: '5' },
]

/** 確定ラインの値を使うので、「確定ラインあり」「確定・暫定のいずれか」のときだけ使える */
export function twoYearDistanceEnabled(status: TwoYearLineFilter): boolean {
  return status === 'confirmed' || status === 'either'
}

/** 2 年足の条件を付けて保存するときの一言（日米で共有）。毎日の当てはめ（統合スクリーナーの保存した条件）は 2 年足の条件を持たない */
export const TWO_YEAR_SAVED_VIEW_NOTE = '保存はこのブラウザの中だけです。2 年足の条件は、毎日の当てはめには入りません。'

export type TwoYearDistanceRange = { minDistancePct: number | null; maxDistancePct: number | null }

/** 全角の数字・記号と、マイナスの記号（−・－）を半角にし、空白を除く */
export function normalizeTwoYearDistanceInput(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[−－‐ー]/g, '-')
    .replace(/＋/g, '+')
    .replace(/[．。]/g, '.')
    .replace(/[\s\u3000]/g, '')
}

/** 入力の文字を読む。空は「指定なし」。数でない・下限が上限より大きいときは error */
export function parseTwoYearDistanceRange(
  rawMin: string | null | undefined,
  rawMax: string | null | undefined,
): TwoYearDistanceRange | { error: 'invalid' | 'range' } {
  const read = (raw: string | null | undefined): number | null | undefined => {
    const text = normalizeTwoYearDistanceInput(raw)
    if (!text) return null
    // 数と小数点と先頭の符号だけを受ける（Number は '0x10' や '1e3' も読むので先に形を見る）
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) return undefined
    const value = Number(text)
    return Number.isFinite(value) ? value : undefined
  }
  const minDistancePct = read(rawMin)
  const maxDistancePct = read(rawMax)
  if (minDistancePct === undefined || maxDistancePct === undefined) return { error: 'invalid' }
  if (minDistancePct !== null && maxDistancePct !== null && minDistancePct > maxDistancePct) return { error: 'range' }
  return { minDistancePct, maxDistancePct }
}

/** 距離を入れたときは、確定ラインの無い銘柄（値が null）は出さない */
export function matchesTwoYearDistance(distancePct: number | null | undefined, range: TwoYearDistanceRange): boolean {
  if (range.minDistancePct === null && range.maxDistancePct === null) return true
  if (distancePct === null || distancePct === undefined || !Number.isFinite(distancePct)) return false
  if (range.minDistancePct !== null && distancePct < range.minDistancePct) return false
  if (range.maxDistancePct !== null && distancePct > range.maxDistancePct) return false
  return true
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : '0'
}

/** URL・保存から読むとき、使えない状態なら距離を捨てる（後で状態を替えても、入れていない距離が効かないように） */
export function twoYearDistanceInitialValue(status: TwoYearLineFilter, raw: string | null | undefined): string {
  return twoYearDistanceEnabled(status) ? raw ?? '' : ''
}

/** 条件の札の文。使えない状態・指定なし・誤りのときは空 */
export function twoYearDistanceLabel(status: TwoYearLineFilter, rawMin: string, rawMax: string): string {
  if (!twoYearDistanceEnabled(status)) return ''
  const range = parseTwoYearDistanceRange(rawMin, rawMax)
  if ('error' in range) return ''
  const { minDistancePct: min, maxDistancePct: max } = range
  if (min === null && max === null) return ''
  if (min !== null && max !== null) return `確定ライン ${signed(min)}%〜${signed(max)}%`
  return min !== null ? `確定ライン ${signed(min)}% 以上` : `確定ライン ${signed(max as number)}% 以下`
}

/** 一覧を読む API に渡す値。使えない状態・誤りのときは渡さない（画面の知らせだけにし、残った距離を効かせない） */
export function twoYearDistanceApiParams(status: TwoYearLineFilter, rawMin: string, rawMax: string): Array<[string, string]> {
  if (!twoYearDistanceEnabled(status)) return []
  const range = parseTwoYearDistanceRange(rawMin, rawMax)
  if ('error' in range) return []
  const params: Array<[string, string]> = []
  // 数にしてから文字に戻すと 0.0000001 が 1e-7 になりサーバーで誤りになるので、半角にした入力の形のまま渡す
  if (range.minDistancePct !== null) params.push([TWO_YEAR_DISTANCE_PARAMS.min, normalizeTwoYearDistanceInput(rawMin)])
  if (range.maxDistancePct !== null) params.push([TWO_YEAR_DISTANCE_PARAMS.max, normalizeTwoYearDistanceInput(rawMax)])
  return params
}
