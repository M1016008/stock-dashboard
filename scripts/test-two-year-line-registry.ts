import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  buildTwoYearLineRegistry,
  evaluateRisingCloseLineAtDate,
  matchesTwoYearLineQuery,
  matchesTwoYearLineFilter,
  parseTwoYearLineFilter,
  parseTwoYearLinePatternFilter,
  projectRisingCloseLineToDates,
  selectTwoYearLineSummaryForQuery,
  twoYearConfirmedDistancePriority,
} from '../lib/two-year-line-registry'
import { projectRisingCloseLineToBars } from '../lib/two-year-line-chart-points'
import type { OHLCV } from '../types/stock'
import {
  TWO_YEAR_DISTANCE_PRESETS,
  TWO_YEAR_SAVED_VIEW_NOTE,
  matchesTwoYearDistance,
  parseTwoYearDistanceRange,
  twoYearDistanceApiParams,
  twoYearDistanceEnabled,
  twoYearDistanceInitialValue,
  twoYearDistanceLabel,
} from '../lib/two-year-line-distance'
import { intervalToSpec, resampleOhlcv, type ChartIntervalCode } from '../lib/timeframes'

function row(date: string, open: number, close: number): OHLCV {
  return { date, open, high: Math.max(open, close) + 2, low: Math.min(open, close) - 2, close, volume: 100 }
}

const history = [
  row('2016-01-04', 100, 98), row('2017-12-29', 98, 80),
  row('2018-01-04', 80, 82), row('2019-12-30', 82, 102),
  row('2020-01-06', 132, 130), row('2021-12-30', 130, 106),
  row('2022-01-04', 106, 108), row('2023-12-29', 108, 124),
  row('2024-01-04', 124, 126), row('2025-12-30', 126, 148),
  row('2026-01-05', 148, 150), row('2027-01-04', 150, 172),
]
const registry = buildTwoYearLineRegistry({
  market: 'JP', securityKey: 'fixture:JP:6098', asOfDate: '2027-01-04',
  priceBasisVersion: 'fixture-raw-v1', history,
  exchangeSessions: history.map((item) => item.date),
})

assert.equal(registry.availability, 'available')
assert.deepEqual(registry.lines.map((line) => [line.id, line.status]), [
  ['three:2020-2022-2024', 'confirmed'], ['four:2020-2022-2024-2026', 'provisional'],
])
assert.equal(registry.latest?.lineId, 'four:2020-2022-2024-2026')
assert.deepEqual(registry.latest?.sourcePeriods, [2020, 2022, 2024, 2026])
assert.equal(registry.latestConfirmed?.pattern, 'three')
assert.equal(registry.latestProvisional?.pattern, 'four')
assert.ok((registry.latestConfirmed?.distancePct ?? 0) < 0, 'current close is below the extended confirmed line')
for (const filter of ['confirmed', 'provisional', 'either', 'none'] as const) {
  assert.equal(matchesTwoYearLineFilter(registry, filter), true)
}
assert.equal(parseTwoYearLineFilter('provisional'), 'provisional')
assert.equal(parseTwoYearLineFilter('bad'), 'none')
assert.equal(parseTwoYearLinePatternFilter('four'), 'four')
assert.equal(parseTwoYearLinePatternFilter('bad'), 'either')

const line = registry.lines[0]
assert.equal(evaluateRisingCloseLineAtDate(line, '2018-12-31'), null)
assert.equal(evaluateRisingCloseLineAtDate(line, line.points[0].date), line.points[0].value)
assert.equal(evaluateRisingCloseLineAtDate(line, line.points[1].date), line.points[1].value)
const projected = projectRisingCloseLineToDates(line, ['2024-01-05', '2023-01-05', '2023-01-05', '2018-12-31'])
assert.ok(projected.some((point) => point.time === line.points[0].date))
assert.ok(projected.some((point) => point.time === line.points[1].date))
assert.ok(projected[1].value > projected[0].value)

const fourOnly = {
  status: 'either',
  pattern: 'four',
  minAngleDeg: 0,
  maxAngleDeg: 90,
} as const
assert.equal(matchesTwoYearLineQuery([registry.latestConfirmed!, registry.latestProvisional!], fourOnly), true)
assert.equal(selectTwoYearLineSummaryForQuery([registry.latestConfirmed!, registry.latestProvisional!], fourOnly)?.status, 'provisional')
assert.equal(matchesTwoYearLineQuery([registry.latestConfirmed!], {
  status: 'confirmed', pattern: 'three', minAngleDeg: registry.latestConfirmed!.angleDeg + 0.01, maxAngleDeg: null,
}), false)
assert.deepEqual(
  [-10, 0.2, -0.5, 5, -3]
    .sort((left, right) => (twoYearConfirmedDistancePriority(right) ?? -Infinity) - (twoYearConfirmedDistancePriority(left) ?? -Infinity)),
  [-0.5, -3, -10, 0.2, 5],
)

const supportedTimeframes: ChartIntervalCode[] = [
  'D', '2D', '3D', 'W', '2W', '3W', 'M', '2M', '3M', '6M', 'Y', '2Y', '3Y', '5Y',
]
for (const interval of supportedTimeframes) {
  const dates = interval === '2Y'
    ? registry.candles.map((candle) => candle.date)
    : resampleOhlcv(history, intervalToSpec(interval)).map((item) => item.date)
  const points = projectRisingCloseLineToDates(line, dates)
  assert.ok(points.length >= 2, `${interval} must retain the source line on its own display dates`)
  for (const point of points) {
    assert.equal(point.value, evaluateRisingCloseLineAtDate(line, point.time), `${interval} must not recompute slope`)
  }
}

// チャートの点（画面だけ）：取引の無い起点の日付（1/1）を足さず、足の本数で結ぶ（画面でまっすぐ）
const barsOnly = projectRisingCloseLineToBars(line, ['2024-01-05', '2023-01-05', '2023-01-05', '2018-12-31'])
assert.deepEqual(barsOnly.map((point) => point.time), ['2023-01-05', '2024-01-05'], 'second anchor beyond the bars falls back to calendar values')
for (const point of barsOnly) assert.equal(point.value, evaluateRisingCloseLineAtDate(line, point.time))
for (const interval of supportedTimeframes) {
  const dates = interval === '2Y'
    ? registry.candles.map((candle) => candle.date)
    : resampleOhlcv(history, intervalToSpec(interval)).map((item) => item.date)
  const points = projectRisingCloseLineToBars(line, dates)
  assert.ok(points.length >= 2, `${interval} keeps the line`)
  assert.ok(points.every((point) => dates.includes(point.time)), `${interval} must not add the non-trading anchor dates`)
  const sorted = [...new Set(dates)].sort()
  const anchorOf = (date: string) => { const index = sorted.findIndex((item) => item >= date); return index < 0 ? null : sorted[index] === date ? index : index - 0.5 }
  const [a0, a1] = [anchorOf(line.points[0].date), anchorOf(line.points[1].date)]
  if (a0 === null || a1 === null || a0 < 0) continue
  const perBar = (line.points[1].value - line.points[0].value) / (a1 - a0)
  for (const point of points) {
    assert.ok(Math.abs(point.value - (line.points[0].value + perBar * (sorted.indexOf(point.time) - a0))) < 1e-9, `${interval} must be straight between the anchors on the bar axis`)
  }
  if (interval === '2Y') for (const anchor of line.points) assert.equal(points.find((point) => point.time === anchor.date)?.value, anchor.value)
}
// 手で計算した値（実装の式の写しではなく）。起点 A=100（1/1、足の間）、B=110（足の上）
{
  const hand = { ...line, points: [{ date: '2021-01-01', value: 100 }, { date: '2021-01-06', value: 110 }] as const }
  // 足 12/30・1/4・1/5・1/6・1/7：A は 12/30 と 1/4 の境目（-0.5 → 0.5 番）、B は 3 番。1 本で 4 円
  assert.deepEqual(projectRisingCloseLineToBars(hand, ['2020-12-30', '2021-01-04', '2021-01-05', '2021-01-06', '2021-01-07']),
    [{ time: '2021-01-04', value: 102 }, { time: '2021-01-05', value: 106 }, { time: '2021-01-06', value: 110 }, { time: '2021-01-07', value: 114 }])
  // 起点 A が最初の足より前：暦日の値に戻る
  assert.deepEqual(projectRisingCloseLineToBars(hand, ['2021-01-04', '2021-01-06']).map((point) => point.value),
    [evaluateRisingCloseLineAtDate(hand, '2021-01-04'), evaluateRisingCloseLineAtDate(hand, '2021-01-06')])
  // 足が 1 本、2 つの起点が同じ境目：暦日の値に戻る（0 で割らない）
  assert.deepEqual(projectRisingCloseLineToBars(hand, ['2021-01-06']), [{ time: '2021-01-06', value: 110 }])
  const sameGap = { ...line, points: [{ date: '2021-01-01', value: 100 }, { date: '2021-01-02', value: 110 }] as const }
  assert.deepEqual(projectRisingCloseLineToBars(sameGap, ['2020-12-30', '2021-01-04']).map((point) => point.value),
    [evaluateRisingCloseLineAtDate(sameGap, '2020-12-30'), evaluateRisingCloseLineAtDate(sameGap, '2021-01-04')].filter((value): value is number => value !== null && value > 0))
}
// 計算の値（角度・距離に使う値）は変わらない
assert.equal(evaluateRisingCloseLineAtDate(line, line.points[1].date), line.points[1].value)

const syntheticUniverse = [
  { ticker: 'BOTH', registry },
  { ticker: 'NONE', registry: { ...registry, lines: [], latest: null } },
  { ticker: 'CONFIRMED', registry: { ...registry, lines: registry.lines.filter((item) => item.status === 'confirmed') } },
  { ticker: 'PROVISIONAL', registry: { ...registry, lines: registry.lines.filter((item) => item.status === 'provisional') } },
]
const applyFilterBeforePagination = (filter: 'confirmed' | 'provisional' | 'either', limit: number) => syntheticUniverse
  .filter((item) => matchesTwoYearLineFilter(item.registry, filter))
  .slice(0, limit)
  .map((item) => item.ticker)
assert.deepEqual(applyFilterBeforePagination('confirmed', 2), ['BOTH', 'CONFIRMED'])
assert.deepEqual(applyFilterBeforePagination('provisional', 2), ['BOTH', 'PROVISIONAL'])
assert.deepEqual(applyFilterBeforePagination('either', 3), ['BOTH', 'CONFIRMED', 'PROVISIONAL'])

const noCalendar = buildTwoYearLineRegistry({
  market: 'US', securityKey: 'fixture:US:AAPL', asOfDate: '2027-01-04',
  priceBasisVersion: 'fixture-split-only-v1', history, exchangeSessions: [],
})
assert.equal(noCalendar.availability, 'calendar_unavailable')
assert.equal(matchesTwoYearLineFilter(noCalendar, 'either'), false)

// 確定ラインとの距離: 境目は含む・丸める前の値で絞る・確定ラインが無ければ出さない
const range = (min: string, max: string) => {
  const parsed = parseTwoYearDistanceRange(min, max)
  assert(!('error' in parsed))
  return parsed
}
assert.equal(matchesTwoYearDistance(-5, range('-5', '3')), true, 'ちょうど −5% は入る')
assert.equal(matchesTwoYearDistance(3, range('-5', '3')), true, 'ちょうど +3% は入る')
assert.equal(matchesTwoYearDistance(-5.04, range('-5', '3')), false, '一覧で −5.0 と見えても、丸める前の −5.04 は外れる')
assert.equal(matchesTwoYearDistance(3.04, range('-5', '3')), false)
assert.equal(matchesTwoYearDistance(-4.96, range('-5', '3')), true)
assert.equal(matchesTwoYearDistance(-50, range('', '3')), true, '上限だけ')
assert.equal(matchesTwoYearDistance(50, range('-5', '')), true, '下限だけ')
assert.equal(matchesTwoYearDistance(null, range('-5', '3')), false, '確定ラインの無い銘柄は出さない')
assert.equal(matchesTwoYearDistance(null, range('', '')), true, '何も入れなければ今と同じ')
assert.deepEqual(parseTwoYearDistanceRange('3', '-5'), { error: 'range' }, '下限が上限より大きい')
assert.deepEqual(parseTwoYearDistanceRange('abc', ''), { error: 'invalid' })
assert.deepEqual(parseTwoYearDistanceRange(' -5 ', '-5'), { minDistancePct: -5, maxDistancePct: -5 })
// 全角・マイナスの記号・空白は読み、字や 16 進・指数の形は誤りにする
assert.deepEqual(parseTwoYearDistanceRange('−５', '＋３'), { minDistancePct: -5, maxDistancePct: 3 })
assert.deepEqual(parseTwoYearDistanceRange('－2．5', ' 3 '), { minDistancePct: -2.5, maxDistancePct: 3 })
assert.deepEqual(parseTwoYearDistanceRange('- 5', '　'), { minDistancePct: -5, maxDistancePct: null })
for (const bad of ['abc', '5%', '0x10', '1e3', '--5', '5-', 'Infinity', '.']) {
  assert.deepEqual(parseTwoYearDistanceRange(bad, ''), { error: 'invalid' }, bad)
}
assert.deepEqual(twoYearDistanceApiParams('confirmed', '−５', '３'), [['twoYearDistMin', '-5'], ['twoYearDistMax', '3']], '全角は半角の数にして渡す')
assert.deepEqual(twoYearDistanceApiParams('confirmed', 'abc', '3'), [], '字のときは渡さない（画面で知らせる）')
assert.deepEqual(twoYearDistanceApiParams('confirmed', '0.0000001', ''), [['twoYearDistMin', '0.0000001']], '小さな小数も指数の形にせず渡す')
assert.deepEqual(parseTwoYearDistanceRange(twoYearDistanceApiParams('confirmed', '0.0000001', '')[0][1], ''), { minDistancePct: 0.0000001, maxDistancePct: null }, '渡した値をサーバーが読める')
// URL・保存から「暫定」「指定なし」と距離を一緒に読んだときは距離を捨てる（後で「確定」に替えても効かない）
assert.equal(twoYearDistanceInitialValue('provisional', '5'), '')
assert.equal(twoYearDistanceInitialValue('none', '5'), '')
assert.equal(twoYearDistanceInitialValue('confirmed', '5'), '5')
assert.equal(twoYearDistanceInitialValue('either', undefined), '', '古い保存には項目が無い')
const presetRange = (label: string) => {
  const preset = TWO_YEAR_DISTANCE_PRESETS.find((item) => item.label === label)
  assert(preset, label)
  return range(preset.min, preset.max)
}
assert.equal(matchesTwoYearDistance(0, presetRange('線の下 5% 以内')), true, '線ちょうどは「線の下」に入る')
assert.equal(matchesTwoYearDistance(0, presetRange('線の上 5% 以内')), true, '線ちょうどは「線の上」にも入る')
assert.equal(matchesTwoYearDistance(0.1, presetRange('線の下 5% 以内')), false)
assert.equal(matchesTwoYearDistance(-0.1, presetRange('線の上 5% 以内')), false)
assert.equal(matchesTwoYearDistance(-3, presetRange('線の上下 3% 以内')), true)
assert.equal(matchesTwoYearDistance(5.01, presetRange('線の上下 5% 以内')), false)
assert.deepEqual(TWO_YEAR_DISTANCE_PRESETS.map((item) => item.label), ['線の下 5% 以内', '線の上下 3% 以内', '線の上下 5% 以内', '線の上 5% 以内'])
assert.deepEqual(['none', 'confirmed', 'provisional', 'either'].map((status) => twoYearDistanceEnabled(status as 'none')), [false, true, false, true])
assert.deepEqual(twoYearDistanceApiParams('confirmed', '-5', '3'), [['twoYearDistMin', '-5'], ['twoYearDistMax', '3']])
assert.deepEqual(twoYearDistanceApiParams('either', '', '3'), [['twoYearDistMax', '3']])
assert.deepEqual(twoYearDistanceApiParams('provisional', '-5', '3'), [], '「暫定ラインあり」では渡さない')
assert.deepEqual(twoYearDistanceApiParams('none', '-5', '3'), [], '「指定なし」では渡さない')
assert.deepEqual(twoYearDistanceApiParams('confirmed', '3', '-5'), [], '下限が上限より大きいときは渡さない（画面で知らせる）')
assert.equal(twoYearDistanceLabel('confirmed', '-5', '3'), '確定ライン −5%〜+3%')
assert.equal(twoYearDistanceLabel('either', '', '3'), '確定ライン +3% 以下')
assert.equal(twoYearDistanceLabel('confirmed', '-5', ''), '確定ライン −5% 以上')
assert.equal(twoYearDistanceLabel('provisional', '-5', '3'), '')
// 2 年足の条件を付けて保存するときの一言は、日米の画面で「指定なし」でないときだけ出す
assert.equal(TWO_YEAR_SAVED_VIEW_NOTE, '保存はこのブラウザの中だけです。2 年足の条件は、毎日の当てはめには入りません。')
{
  assert.match(readFileSync('components/screener/JpScreenerClient.tsx', 'utf8'), /note=\{selectedTwoYearLine !== 'none' \? TWO_YEAR_SAVED_VIEW_NOTE : undefined\}/)
  assert.match(readFileSync('components/us/UsScreenerClient.tsx', 'utf8'), /note=\{twoYearLine !== 'none' \? TWO_YEAR_SAVED_VIEW_NOTE : undefined\}/)
}

console.log('24-month line registry tests passed')
