import assert from 'node:assert/strict'
import { changeToneClass, formatChangePct, formatLargeJp, formatPrice, NO_VALUE, sortRowsNullsLast } from '@/lib/table-format'

// 騰落率: 小数 2 桁、0 は符号なし、マイナスは「−」（design-rules の例）
assert.equal(formatChangePct(1.234), '+1.23%')
assert.equal(formatChangePct(-0.45), '−0.45%')
assert.equal(formatChangePct(0), '0.00%')
assert.equal(formatChangePct(-0.004), '0.00%', 'rounds to zero without a sign')
assert.equal(formatChangePct(0.004), '0.00%')
assert.equal(formatChangePct(12.4), '+12.40%')
for (const missing of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(formatChangePct(missing), NO_VALUE)
assert.equal(NO_VALUE, '—')

// 株価: 桁区切り、小数がある値だけ 1 桁
assert.equal(formatPrice(2845), '2,845')
assert.equal(formatPrice(12350), '12,350')
assert.equal(formatPrice(371.26), '371.3')
assert.equal(formatPrice(1532.05), '1,532.1')
assert.equal(formatPrice(0.5), '0.5')
assert.equal(formatPrice(null), NO_VALUE)

// 大きな数: 万・億・兆、有効数字 3〜4 桁（design-rules の例 186.2万・52.9億・1.15兆・1,820億）
assert.equal(formatLargeJp(1_862_000), '186.2万')
assert.equal(formatLargeJp(5.29e9), '52.9億')
assert.equal(formatLargeJp(1.15e12), '1.15兆')
assert.equal(formatLargeJp(1.82e11), '1,820億')
assert.equal(formatLargeJp(6.4e10), '640.0億')
assert.equal(formatLargeJp(6.4e8), '6.40億')
assert.equal(formatLargeJp(10_000), '1.00万')
assert.equal(formatLargeJp(5_300), '5,300', 'below 1万 stays an integer')
assert.equal(formatLargeJp(0), '0')
assert.equal(formatLargeJp(99_996_000), '1.00億', '9,999.6万 moves up to 億')
assert.equal(formatLargeJp(2.5e16), '25,000兆', 'no unit above 兆')
assert.equal(formatLargeJp(-1.5e8), '−1.50億')
assert.equal(formatLargeJp(undefined), NO_VALUE)

// 色: サイトの上昇・下落の色の値
assert.equal(changeToneClass(1), 'text-[var(--color-price-up)]')
assert.equal(changeToneClass(-1), 'text-[var(--color-price-down)]')
assert.equal(changeToneClass(0), 'text-[var(--color-text-secondary)]')
assert.equal(changeToneClass(0.004), 'text-[var(--color-text-secondary)]', '0.00% is shown without the up colour')
assert.equal(changeToneClass(-0.004), 'text-[var(--color-text-secondary)]')
for (const value of [0.005, -0.005, 0.004, -0.004, 1.239]) {
  // 色は字と同じ丸めで決める（0.00% は変化なしの色、−0.01% は下落の色）
  const shown = formatChangePct(value)
  const expected = shown === '0.00%' ? 'text-[var(--color-text-secondary)]' : shown.startsWith('+') ? 'text-[var(--color-price-up)]' : 'text-[var(--color-price-down)]'
  assert.equal(changeToneClass(value), expected, `${value} ${shown}`)
}
assert.equal(changeToneClass(null), 'text-[var(--color-text-tertiary)]')

// 並べ替え: 前の従来テクニカルの比べ方（JpScreenerClient.tsx の copy.sort、aad6b3a）と同じ順になる
function previousSort<Row>(rows: readonly Row[], value: (row: Row) => unknown, sortDir: 'asc' | 'desc'): Row[] {
  const copy = [...rows]
  const dir = sortDir === 'asc' ? 1 : -1
  copy.sort((a, b) => {
    const av = value(a)
    const bv = value(b)
    if (av == null && bv == null) return 0
    if (av == null) return 1
    if (bv == null) return -1
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir
    return String(av).localeCompare(String(bv), 'ja') * dir
  })
  return copy
}

let seed = 20261228
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648
  return seed / 2147483648
}
const names = ['トヨタ自動車', 'ソニーグループ', '東和精機', 'あおぞら銀行', 'ＡＢＣマート', 'ABC', 'abc', '01:プライム', '02:スタンダード', '日本郵船', 'ニトリ', '']
type Row = { id: number; num: number | null | undefined; text: string | null; mixed: number | string | null }
const rows: Row[] = Array.from({ length: 4000 }, (_, id) => {
  const r = random()
  return {
    id,
    num: r < 0.08 ? null : r < 0.12 ? undefined : Math.round((random() - 0.5) * 2000) / 10, // 値なしと同じ値を混ぜる
    text: r < 0.1 ? null : names[Math.floor(random() * names.length)],
    mixed: r < 0.05 ? null : r < 0.5 ? Math.round(random() * 50) : names[Math.floor(random() * names.length)],
  }
})
for (const key of ['num', 'text', 'mixed'] as const) {
  for (const dir of ['asc', 'desc'] as const) {
    const value = (row: Row) => row[key]
    const next = sortRowsNullsLast(rows, value, dir).map((row) => row.id)
    assert.deepEqual(next, previousSort(rows, value, dir).map((row) => row.id), `${key} ${dir} keeps the previous order`)
    const firstMissing = next.findIndex((id) => rows[id][key] == null)
    assert.ok(firstMissing > 0, `${key} has missing values`)
    assert.ok(next.slice(firstMissing).every((id) => rows[id][key] == null), `${key} ${dir}: missing values are last`)
  }
}
// 同じ値の行は元の順のまま（安定）。元の配列は変えない
const ties = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }, { id: 'c', v: null }, { id: 'd', v: 1 }]
assert.deepEqual(sortRowsNullsLast(ties, (row) => row.v, 'desc').map((row) => row.id), ['a', 'b', 'd', 'c'])
assert.deepEqual(ties.map((row) => row.id), ['a', 'b', 'c', 'd'])

// 並べ替えの値は 1 行に 1 回だけ計算する
let calls = 0
sortRowsNullsLast(rows, (row) => { calls += 1; return row.num }, 'asc')
assert.equal(calls, rows.length)

console.log('table-format tests passed')
