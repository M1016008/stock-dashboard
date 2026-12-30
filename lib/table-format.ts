// lib/table-format.ts
// 表の数の書き方と並べ替え（design-rules の「数字」「表」の決まり）。画面ごとの fmt 関数は、表を作り直すときにこれへ寄せる。

/** 値が無いときの字。0 で埋めない */
export const NO_VALUE = '—'
const MINUS = '−'

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function grouped(value: number, digits: number): string {
  return value.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** 騰落率: 小数 2 桁、+1.23%／−0.45%／0.00%（0 は符号なし） */
export function formatChangePct(value: number | null | undefined): string {
  if (!isNumber(value)) return NO_VALUE
  const text = Math.abs(value).toFixed(2)
  if (text === '0.00') return '0.00%'
  return `${value > 0 ? '+' : MINUS}${text}%`
}

/** 株価: 桁区切り、小数なし（小数がある値だけ 1 桁） */
export function formatPrice(value: number | null | undefined): string {
  if (!isNumber(value)) return NO_VALUE
  const text = grouped(Math.abs(value), Number.isInteger(value) ? 0 : 1)
  return value < 0 ? `${MINUS}${text}` : text
}

const UNITS = [
  { size: 1e4, label: '万' },
  { size: 1e8, label: '億' },
  { size: 1e12, label: '兆' },
] as const

/** 大きな数: 万・億・兆、有効数字 3〜4 桁（186.2万・52.9億・1.15兆・1,820億）。1 万より小さい数は整数 */
export function formatLargeJp(value: number | null | undefined): string {
  if (!isNumber(value)) return NO_VALUE
  const abs = Math.abs(value)
  const sign = value < 0 ? MINUS : ''
  let index = UNITS.findLastIndex((unit) => abs >= unit.size)
  if (index < 0) return sign + grouped(Math.round(abs), 0)
  for (;;) {
    const scaled = abs / UNITS[index].size
    const digits = scaled >= 1000 ? 0 : scaled >= 10 ? 1 : 2
    const rounded = Math.round(scaled * 10 ** digits) / 10 ** digits
    // 9,999.6万 は 1.00億 にする（上の単位が有るとき）
    if (rounded >= 10000 && index < UNITS.length - 1) {
      index += 1
      continue
    }
    return sign + grouped(rounded, digits) + UNITS[index].label
  }
}

/** 上昇・下落の字の色（サイトの色の値）。小数 2 桁で 0 になる値（0.00%）は変化なし、値が無いときは薄い字 */
export function changeToneClass(value: number | null | undefined): string {
  if (!isNumber(value)) return 'text-[var(--color-text-tertiary)]'
  if (Math.abs(value).toFixed(2) === '0.00') return 'text-[var(--color-text-secondary)]' // formatChangePct と同じ丸め
  return value > 0 ? 'text-[var(--color-price-up)]' : 'text-[var(--color-price-down)]'
}

const collator = new Intl.Collator('ja')

/**
 * 並べ替え。値が無い行（null・undefined）は向きに関係なく最後。数は数として、ほかは日本語の順（localeCompare(…, 'ja') と同じ）。
 * 並べ替えの値は 1 行に 1 回だけ計算する（銘柄の多い表でも比べるたびに計算しない）。同じ値の行は元の順のまま。
 */
export function sortRowsNullsLast<Row>(rows: readonly Row[], value: (row: Row) => unknown, dir: 'asc' | 'desc'): Row[] {
  const sign = dir === 'asc' ? 1 : -1
  return rows
    .map((row) => ({ row, key: value(row) }))
    .sort((a, b) => {
      if (a.key == null && b.key == null) return 0
      if (a.key == null) return 1
      if (b.key == null) return -1
      if (typeof a.key === 'number' && typeof b.key === 'number') return (a.key - b.key) * sign
      return collator.compare(String(a.key), String(b.key)) * sign
    })
    .map((item) => item.row)
}
