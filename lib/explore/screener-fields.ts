// lib/explore/screener-fields.ts
// 「条件で絞る」の絞り込みの段（欄の定義）。日本株・米国株の一覧は、段の番号と見出しをここから出す。
// 市場ごとの違い（日本だけ: 市場区分・貸借、米国だけ: 取引所・資産種別と品質）もここで決める。
// 商品の絞り込みは別の作り（components/commodities/CommodityScreener.tsx のフォーム）なので入れていない。

export type ScreenerArea = 'jp' | 'us'

export type ScreenerFieldId =
  | 'segment' | 'exchange' | 'sector' | 'margin' | 'assetQuality' | 'volume' | 'earnings'
  | 'ma200' | 'marketCap' | 'shortTerm' | 'physical' | 'twoYearLine' | 'stage'

type ScreenerField = {
  id: ScreenerFieldId
  areas: readonly ScreenerArea[]
  label: string | Record<ScreenerArea, string>
}

/** 画面に並べる順。市場で使えない段は飛ばし、番号は詰める */
export const SCREENER_FIELDS: readonly ScreenerField[] = [
  { id: 'segment', areas: ['jp'], label: '市場区分で絞り込み（任意）' },
  { id: 'exchange', areas: ['us'], label: '取引所で絞り込み（任意）' },
  // 米国の業種は SEC SIC 分類で、株式だけにある
  { id: 'sector', areas: ['jp', 'us'], label: { jp: '業種で絞り込み（任意）', us: '業種で絞り込み（株式）' } },
  { id: 'margin', areas: ['jp'], label: '貸借/信用で絞り込み（任意）' },
  { id: 'assetQuality', areas: ['us'], label: '資産種別・価格データ品質で絞り込み（任意）' },
  { id: 'volume', areas: ['jp', 'us'], label: '出来高下限で絞り込み（任意）' },
  { id: 'earnings', areas: ['jp', 'us'], label: '次回決算までで絞り込み・並び替え（任意）' },
  { id: 'ma200', areas: ['jp', 'us'], label: '200日移動平均線で絞り込み・並び替え（任意）' },
  // 日本は区切りを複数選べる。米国は 1 つ
  { id: 'marketCap', areas: ['jp', 'us'], label: { jp: '時価総額で絞り込み（任意 / 複数選択可）', us: '時価総額で絞り込み（任意）' } },
  { id: 'shortTerm', areas: ['jp', 'us'], label: '短期チェックで絞り込み（任意）' },
  { id: 'physical', areas: ['jp', 'us'], label: 'Physical Momentumで絞り込み（任意）' },
  { id: 'twoYearLine', areas: ['jp', 'us'], label: '24か月足ラインで絞り込み（任意）' },
  { id: 'stage', areas: ['jp', 'us'], label: 'HEXステージで絞り込み（任意 / 複数系統 AND）' },
]

export function screenerField(area: ScreenerArea, id: ScreenerFieldId): { step: number; label: string } {
  const fields = SCREENER_FIELDS.filter((field) => field.areas.includes(area))
  const index = fields.findIndex((field) => field.id === id)
  if (index < 0) throw new Error(`${id} is not a ${area} screener field`)
  const { label } = fields[index]
  return { step: index + 1, label: typeof label === 'string' ? label : label[area] }
}

export type StageAxisKey = 'daily_a' | 'daily_b' | 'weekly_a' | 'weekly_b' | 'monthly_a' | 'monthly_b'
export type StageSelection = Partial<Record<StageAxisKey, number[]>>

/** 6 ステージの 6 つの軸（URL の名前は各画面が持つ） */
export const STAGE_AXES: readonly { key: StageAxisKey; label: string; color: string }[] = [
  { key: 'daily_a', label: '日足A', color: '#ef4444' },
  { key: 'daily_b', label: '日足B', color: '#f59e0b' },
  { key: 'weekly_a', label: '週足A', color: '#22c55e' },
  { key: 'weekly_b', label: '週足B', color: '#3b82f6' },
  { key: 'monthly_a', label: '月足A', color: '#a855f7' },
  { key: 'monthly_b', label: '月足B', color: '#ec4899' },
]

/** 軸の中のステージを付け外しする。同じ軸の中は小さい順、空になった軸は消す */
export function toggleStage(selection: StageSelection, axis: StageAxisKey, stage: number): StageSelection {
  const next = { ...selection }
  const current = next[axis] ?? []
  const values = current.includes(stage) ? current.filter((value) => value !== stage) : [...current, stage].sort((a, b) => a - b)
  if (values.length > 0) next[axis] = values
  else delete next[axis]
  return next
}

export function hasAnyStage(selection: StageSelection): boolean {
  return STAGE_AXES.some((axis) => Boolean(selection[axis.key]?.length))
}
