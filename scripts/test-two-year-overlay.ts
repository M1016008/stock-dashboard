import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import type { TwoYearCandle } from '../lib/two-year-candles'
import { buildTwoYearOverlayBoxes, estimateBarsAhead, twoYearRangeAutoscale, twoYearTickLabel } from '../lib/two-year-overlay'

const candle = (startYear: number, open: number, close: number, status: TwoYearCandle['status'] = 'confirmed'): TwoYearCandle => ({
  date: `${startYear + 1}-12-30`,
  open, high: Math.max(open, close) + 5, low: Math.min(open, close) - 5, close, volume: 0,
  periodStart: `${startYear}-01-01`, periodEnd: `${startYear + 1}-12-31`, midpointDate: `${startYear + 1}-01-01`,
  firstSourceDate: `${startYear}-01-04`, lastSourceDate: `${startYear + 1}-12-30`, startYear, status,
  provisionalEligible: false, missingSessionCount: 0, exchangeTimeZone: 'Asia/Tokyo',
})

// 目盛り
assert.equal(twoYearTickLabel(2022), '2022-23')
assert.equal(twoYearTickLabel(2099), '2099-00')

// 2 年足だけの表示：隙間なし（右端 = 次の左端）
const candles = [candle(2022, 100, 150), candle(2024, 150, 120), candle(2026, 120, 125, 'forming')]
const twoYear = buildTwoYearOverlayBoxes(candles, candles.map((c) => c.date), 'two-year')
assert.deepEqual(twoYear.map((b) => [b.fromLogical, b.toLogical]), [[-0.5, 0.5], [0.5, 1.5], [1.5, 2.5]])
assert.deepEqual(twoYear.map((b) => b.rising), [true, false, true])
assert.equal(twoYear[2].label, '2026〜2027（形成中）')

// 重ねる表示：月末の月足（2023-01〜2026-12）。期間に入る足の範囲、形成中の箱は 2027-12 まで延ばす
const months: string[] = []
for (let y = 2023; y <= 2026; y++) for (let m = 1; m <= 12; m++) months.push(`${y}-${String(m).padStart(2, '0')}-28`)
const overlay = buildTwoYearOverlayBoxes(candles, months, 'overlay')
assert.equal(overlay.length, 3)
assert.deepEqual([overlay[0].fromLogical, overlay[0].toLogical], [-0.5, 11.5]) // 2022〜23 は 2023 の 12 本だけ
assert.deepEqual([overlay[1].fromLogical, overlay[1].toLogical], [11.5, 35.5])
assert.equal(overlay[2].fromLogical, 35.5)
assert.ok(Math.abs(overlay[2].toLogical - (47.5 + 12)) <= 1, `forming box reaches 2027-12: ${overlay[2].toLogical}`)
assert.equal(overlay[2].midLogical, (overlay[2].fromLogical + overlay[2].toLogical) / 2)

// 履歴が途中で終わった過去の不完全な箱は延ばさず、名前に（不完全）
const ended = buildTwoYearOverlayBoxes([candle(2026, 100, 110, 'incomplete')], months, 'overlay')
assert.deepEqual([ended[0].toLogical, ended[0].label], [47.5, '2026〜2027（不完全）'])

// 高値・安値の枠：見えている範囲にかかる箱の高値・安値を価格の軸に入れる（境目にかかる箱も入る）
assert.deepEqual(twoYearRangeAutoscale(overlay, 40, 47), { priceRange: { minValue: overlay[2].low, maxValue: overlay[2].high } })
assert.deepEqual(twoYearRangeAutoscale(overlay, 30, 40), {
  priceRange: { minValue: Math.min(overlay[1].low, overlay[2].low), maxValue: Math.max(overlay[1].high, overlay[2].high) },
})
assert.equal(twoYearRangeAutoscale(overlay, 200, 300), null)
assert.equal(twoYearRangeAutoscale([], 0, 10), null)

// 足が 1 本も入らない期間（データより前）は出さない。足が無ければ空
assert.equal(buildTwoYearOverlayBoxes([candle(2010, 1, 2)], months, 'overlay').length, 0)
assert.deepEqual(buildTwoYearOverlayBoxes(candles, [], 'overlay'), [])

// 先の足の見込み：平日の日足なら 1 年で約 250〜262 本、過去の日付なら 0
const weekdays: string[] = []
for (let d = Date.parse('2026-01-01T00:00:00Z'); d <= Date.parse('2026-12-31T00:00:00Z'); d += 86_400_000) {
  const day = new Date(d).getUTCDay()
  if (day !== 0 && day !== 6) weekdays.push(new Date(d).toISOString().slice(0, 10))
}
const ahead = estimateBarsAhead(weekdays, '2027-12-31')
assert.ok(ahead >= 250 && ahead <= 265, `bars ahead ${ahead}`)
assert.equal(estimateBarsAhead(weekdays, '2026-06-01'), 0)
assert.equal(estimateBarsAhead(['2026-01-05'], '2027-12-31'), 0)

// 画面：初めは切、箱はローソク足の後ろ、4px で足と終値の線を替える、軸にはみ出さない描き方
const chart = readFileSync(new URL('../components/charts/CandlestickChart.tsx', import.meta.url), 'utf8')
const primitive = readFileSync(new URL('../components/charts/TwoYearOverlayPrimitive.ts', import.meta.url), 'utf8')
assert.match(chart, /const \[twoYearOverlay, setTwoYearOverlay\] = useState\(false\)/)
assert.match(chart, /const \[twoYearRange, setTwoYearRange\] = useState\(false\)/)
assert.match(chart, /candleSeries\.attachPrimitive\(twoYearOverlayPrimitive\)/)
assert.match(chart, /< TWO_YEAR_OVERLAY_CANDLE_MIN_SPACING_PX/)
assert.match(chart, /overlayActive \? \{ minBarSpacing: 0\.05 \}/)
assert.match(primitive, /zOrder: \(\) => 'bottom'/)
// 重ねるのは 2 年より短い足だけ。2 年足の表示は最新値の札を残す
assert.match(chart, /!\['2Y', '3Y', '5Y'\]\.includes\(effectiveInterval\)/)
assert.match(chart, /CANDLE_HIDDEN, priceLineColor: '#475569'/)
assert.match(primitive, /setLineDash\(\[4, 3\]\)/)
// 枠が切なら価格の軸に何も足さない
assert.match(primitive, /if \(!this\.options\.showRange\) return null/)

console.log('two-year overlay tests passed')
