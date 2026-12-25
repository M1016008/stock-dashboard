import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  CHART_INTERVAL_OPTIONS,
  createTimeframeBucketContext,
  defaultMaLinesForInterval,
  intervalLabel,
  intervalToSpec,
  parseInterval,
  requiresTradingSessionCalendar,
  resampleOhlcv,
  resampleOhlcvOnCoveredTradingSessions,
  resampleOhlcvWithTradingSessions,
  specToIntervalCode,
} from '@/lib/timeframes'
import { getJpTradingDates } from '@/lib/server/jp-market-calendar'
import { buildOhlcvHistoryResponse, parseOhlcvHistoryQuery } from '@/lib/server/ohlcv-history-route'
import { buildHistoricalAnalogChartSeries } from '@/lib/ml/historical-analog-chart'
import type { OHLCV } from '@/types/stock'

const rows: OHLCV[] = [
  { date: '2026-01-29', open: 100, high: 110, low: 95, close: 105, volume: 1_000 },
  { date: '2026-01-30', open: 106, high: 112, low: 101, close: 108, volume: 2_000 },
  { date: '2026-02-02', open: 109, high: 120, low: 107, close: 118, volume: 3_000 },
  { date: '2026-02-03', open: 117, high: 119, low: 111, close: 113, volume: 4_000 },
  { date: '2026-02-06', open: 114, high: 124, low: 112, close: 122, volume: 5_000 },
  { date: '2026-02-09', open: 123, high: 130, low: 121, close: 128, volume: 6_000 },
  { date: '2026-02-13', open: 127, high: 131, low: 120, close: 121, volume: 7_000 },
  { date: '2026-03-02', open: 122, high: 140, low: 119, close: 136, volume: 8_000 },
]
const tradingViewContext = createTimeframeBucketContext(getJpTradingDates('2026-01-01', '2026-12-31'))
const marketSessions = getJpTradingDates('2026-01-01', '2026-12-31')

function candleKey(row: OHLCV) {
  return {
    date: row.date,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
  }
}

const twoDay = resampleOhlcv(rows, { timeframe: 'day', multiplier: 2 }, tradingViewContext).map(candleKey)
assert.deepEqual(twoDay[0], { date: '2026-01-29', open: 100, high: 110, low: 95, close: 105, volume: 1_000 })
assert.deepEqual(twoDay[1], { date: '2026-02-02', open: 106, high: 120, low: 101, close: 118, volume: 5_000 })

const threeDay = resampleOhlcv(rows, { timeframe: 'day', multiplier: 3 }, tradingViewContext).map(candleKey)
assert.deepEqual(threeDay[0], { date: '2026-01-29', open: 100, high: 110, low: 95, close: 105, volume: 1_000 })
assert.deepEqual(threeDay[1], { date: '2026-02-03', open: 106, high: 120, low: 101, close: 113, volume: 9_000 })

for (const interval of ['2D', '3D'] as const) {
  const spec = CHART_INTERVAL_OPTIONS.find((option) => option.code === interval)!.spec
  assert.equal(requiresTradingSessionCalendar(spec), true)
  assert.deepEqual(
    resampleOhlcvWithTradingSessions(rows, spec, marketSessions),
    resampleOhlcv(rows, spec, tradingViewContext),
    `${interval} must use the exchange-session calendar`,
  )
  assert.notDeepEqual(
    resampleOhlcv(rows, spec),
    resampleOhlcvWithTradingSessions(rows, spec, marketSessions),
    `${interval} must not derive buckets from sparse symbol observations`,
  )
}

for (const option of CHART_INTERVAL_OPTIONS.filter((item) => item.code !== '2D' && item.code !== '3D')) {
  assert.deepEqual(
    resampleOhlcvWithTradingSessions(rows, option.spec, marketSessions),
    resampleOhlcv(rows, option.spec),
    `${option.code} semantics must remain unchanged`,
  )
}
assert.equal(CHART_INTERVAL_OPTIONS.length, 14)
const pending: Promise<void>[] = []

// 銘柄の値動きが、暦（基準の銘柄の売買日。米国株は SPY で 1993 年から）より古くからある場合（AAPL は 1980 年から）。
// 本番のログ: /api/physical-momentum の 2D で「Trading-year session index is required」が 500（12/25 の点検）。
{
  const twoDaySpec = intervalToSpec('2D')
  const older: OHLCV[] = [
    { date: '2025-12-29', open: 90, high: 91, low: 89, close: 90, volume: 10 },
    { date: '2025-12-30', open: 91, high: 92, low: 90, close: 91, volume: 10 },
    ...rows,
  ]
  assert.throws(() => resampleOhlcvWithTradingSessions(older, twoDaySpec, marketSessions), /Trading-year session index is required/)
  // 暦より前の行は外し、残りは前と同じ足になる
  assert.deepEqual(
    resampleOhlcvOnCoveredTradingSessions(older, twoDaySpec, marketSessions),
    resampleOhlcvWithTradingSessions(rows, twoDaySpec, marketSessions),
  )
  // 暦の順が逆でも、最初の売買日で切る
  assert.deepEqual(
    resampleOhlcvOnCoveredTradingSessions(older, twoDaySpec, [...marketSessions].reverse()),
    resampleOhlcvWithTradingSessions(rows, twoDaySpec, marketSessions),
  )
  // 暦の中にあるはずの日が暦に無い（基準の銘柄のその日がまだ無い、または穴）ときは null（2D を出さない）
  const withoutFeb2 = marketSessions.filter((date) => date !== '2026-02-02')
  assert.equal(resampleOhlcvOnCoveredTradingSessions(rows, twoDaySpec, withoutFeb2), null)
  const latestMissing = marketSessions.filter((date) => date <= '2026-02-13')
  assert.equal(resampleOhlcvOnCoveredTradingSessions(rows, twoDaySpec, latestMissing), null)
  assert.equal(resampleOhlcvOnCoveredTradingSessions(rows, twoDaySpec, []), null)
  // 暦より前の行しか無いときは空の足
  assert.deepEqual(resampleOhlcvOnCoveredTradingSessions(older.slice(0, 2), twoDaySpec, marketSessions), [])
  // 2D・3D 以外は暦を使わず、前と同じ
  assert.deepEqual(resampleOhlcvOnCoveredTradingSessions(older, intervalToSpec('W'), []), resampleOhlcv(older, intervalToSpec('W')))

  const momentumRoute = fs.readFileSync(path.join(process.cwd(), 'app/api/physical-momentum/[ticker]/route.ts'), 'utf8')
  assert.match(momentumRoute, /resampleOhlcvOnCoveredTradingSessions\(prices, spec, marketSessions\)[\s\S]{0,80}if \(!candles\) continue/)
  assert.doesNotMatch(momentumRoute, /resampleOhlcvWithTradingSessions\(/)

  // 同じ件が残っていた 3 か所（Codex #191 R1）: 個別銘柄のチャート（全期間を読み、2D は画面の中で区切る）・過去の似た形のチャート・履歴の API
  const analogCovered = buildHistoricalAnalogChartSeries(rows, '2D', '2026-02-02', '2026-02-09', marketSessions)
  assert.ok(analogCovered)
  assert.deepEqual(buildHistoricalAnalogChartSeries(older, '2D', '2026-02-02', '2026-02-09', marketSessions), analogCovered)
  assert.equal(buildHistoricalAnalogChartSeries(rows, '2D', '2026-02-02', '2026-02-09', withoutFeb2), null)
  // 暦より前に終わる期間は、暦の後の足を代わりに光らせない（Codex #191 R2）。日足は今までどおり
  assert.equal(buildHistoricalAnalogChartSeries(older, '2D', '2025-12-29', '2025-12-30', marketSessions), null)
  assert.equal(buildHistoricalAnalogChartSeries(older, 'D', '2025-12-29', '2025-12-30', marketSessions)?.highlightStart, '2025-12-29')
  const candlestickSource = fs.readFileSync(path.join(process.cwd(), 'components/charts/CandlestickChart.tsx'), 'utf8')
  assert.match(candlestickSource, /resampleOhlcvOnCoveredTradingSessions\(analysisRows, effectiveSpec, fetchedMarketSessions\) \?\? \[\]/)
  for (const source of [candlestickSource, fs.readFileSync(path.join(process.cwd(), 'lib/server/ohlcv-history-route.ts'), 'utf8'), fs.readFileSync(path.join(process.cwd(), 'lib/ml/historical-analog-chart.ts'), 'utf8')]) {
    assert.doesNotMatch(source, /resampleOhlcvWithTradingSessions/)
  }
  pending.push((async () => {
    const respond = async (history: OHLCV[], sessions: string[]) => {
      const query = parseOhlcvHistoryQuery('http://local.test/api/us/history/AAPL?period=all&interval=2D')
      assert.ok(!(query instanceof Response))
      const response = await buildOhlcvHistoryResponse({
        query,
        ticker: 'AAPL',
        market: 'US',
        history,
        priceBasisVersion: 'test',
        metaCalendarFallbackFromDate: null,
        loadSessionDates: async (fromDate) => sessions.filter((date) => date >= fromDate),
        loadLatestSessionDate: async () => sessions.at(-1) ?? null,
      })
      return { status: response.status, body: await response.json() as unknown }
    }
    const covered = await respond(rows, marketSessions)
    assert.equal(covered.status, 200)
    assert.deepEqual(await respond(older, marketSessions), covered)
    assert.deepEqual(await respond(rows, withoutFeb2), { status: 200, body: [] })
  })())
}

const fiveDay = resampleOhlcv(rows, { timeframe: 'day', multiplier: 5 }, tradingViewContext).map(candleKey)
assert.deepEqual(fiveDay[0], { date: '2026-02-02', open: 100, high: 120, low: 95, close: 118, volume: 6_000 })

const weekly = resampleOhlcv(rows, { timeframe: 'week', multiplier: 1 }).map(candleKey)
assert.deepEqual(weekly[0], { date: '2026-01-30', open: 100, high: 112, low: 95, close: 108, volume: 3_000 })
assert.deepEqual(weekly[1], { date: '2026-02-06', open: 109, high: 124, low: 107, close: 122, volume: 12_000 })

const twoWeek = resampleOhlcv(rows, { timeframe: 'week', multiplier: 2 }, tradingViewContext).map(candleKey)
assert.deepEqual(twoWeek[0], { date: '2026-01-30', open: 100, high: 112, low: 95, close: 108, volume: 3_000 })
assert.deepEqual(twoWeek[1], { date: '2026-02-13', open: 109, high: 131, low: 107, close: 121, volume: 25_000 })

const threeWeek = resampleOhlcv(rows, { timeframe: 'week', multiplier: 3 }, tradingViewContext).map(candleKey)
assert.deepEqual(threeWeek[0], { date: '2026-02-13', open: 100, high: 131, low: 95, close: 121, volume: 28_000 })
assert.deepEqual(threeWeek[1], { date: '2026-03-02', open: 122, high: 140, low: 119, close: 136, volume: 8_000 })

const fiveWeek = resampleOhlcv(rows, { timeframe: 'week', multiplier: 5 }, tradingViewContext).map(candleKey)
assert.deepEqual(fiveWeek[0], { date: '2026-02-06', open: 100, high: 124, low: 95, close: 122, volume: 15_000 })

const monthly = resampleOhlcv(rows, { timeframe: 'month', multiplier: 1 }).map(candleKey)
assert.deepEqual(monthly[0], { date: '2026-01-30', open: 100, high: 112, low: 95, close: 108, volume: 3_000 })
assert.deepEqual(monthly[1], { date: '2026-02-13', open: 109, high: 131, low: 107, close: 121, volume: 25_000 })

const twoMonth = resampleOhlcv(rows, { timeframe: 'month', multiplier: 2 }).map(candleKey)
assert.deepEqual(twoMonth[0], { date: '2026-02-13', open: 100, high: 131, low: 95, close: 121, volume: 28_000 })
assert.deepEqual(twoMonth[1], { date: '2026-03-02', open: 122, high: 140, low: 119, close: 136, volume: 8_000 })

const threeMonth = resampleOhlcv(rows, { timeframe: 'month', multiplier: 3 }).map(candleKey)
assert.deepEqual(threeMonth[0], { date: '2026-03-02', open: 100, high: 140, low: 95, close: 136, volume: 36_000 })

const fiveMonth = resampleOhlcv(rows, { timeframe: 'month', multiplier: 5 }).map(candleKey)
assert.deepEqual(fiveMonth[0], { date: '2026-03-02', open: 100, high: 140, low: 95, close: 136, volume: 36_000 })

const halfYearRows: OHLCV[] = [
  ...rows,
  { date: '2026-07-01', open: 141, high: 150, low: 138, close: 148, volume: 9_000 },
  { date: '2026-12-30', open: 149, high: 165, low: 145, close: 160, volume: 10_000 },
]
const sixMonth = resampleOhlcv(halfYearRows, { timeframe: 'month', multiplier: 6 }).map(candleKey)
assert.deepEqual(sixMonth[0], { date: '2026-03-02', open: 100, high: 140, low: 95, close: 136, volume: 36_000 })
assert.deepEqual(sixMonth[1], { date: '2026-12-30', open: 141, high: 165, low: 138, close: 160, volume: 19_000 })

const sixMonthSubset = resampleOhlcv(halfYearRows.filter((row) => row.date >= '2026-07-01'), {
  timeframe: 'month',
  multiplier: 6,
}).map(candleKey)
assert.deepEqual(sixMonthSubset, sixMonth.slice(1))

const yearlyRows: OHLCV[] = [
  { date: '2023-01-04', open: 80, high: 90, low: 75, close: 86, volume: 100 },
  { date: '2023-12-29', open: 87, high: 115, low: 82, close: 110, volume: 200 },
  { date: '2024-01-04', open: 112, high: 120, low: 105, close: 118, volume: 300 },
  { date: '2024-12-30', open: 119, high: 140, low: 108, close: 135, volume: 400 },
  { date: '2025-01-06', open: 136, high: 145, low: 125, close: 130, volume: 500 },
  { date: '2025-12-30', open: 131, high: 150, low: 120, close: 148, volume: 600 },
  { date: '2026-01-05', open: 149, high: 155, low: 140, close: 152, volume: 700 },
]

const yearly = resampleOhlcv(yearlyRows, { timeframe: 'year', multiplier: 1 }).map(candleKey)
assert.deepEqual(yearly[0], { date: '2023-12-29', open: 80, high: 115, low: 75, close: 110, volume: 300 })
assert.deepEqual(yearly[2], { date: '2025-12-30', open: 136, high: 150, low: 120, close: 148, volume: 1_100 })

const twoYear = resampleOhlcv(yearlyRows, { timeframe: 'year', multiplier: 2 }).map(candleKey)
assert.deepEqual(twoYear[0], { date: '2023-12-29', open: 80, high: 115, low: 75, close: 110, volume: 300 })
assert.deepEqual(twoYear[1], { date: '2025-12-30', open: 112, high: 150, low: 105, close: 148, volume: 1_800 })
assert.deepEqual(twoYear[2], { date: '2026-01-05', open: 149, high: 155, low: 140, close: 152, volume: 700 })

const threeYear = resampleOhlcv(yearlyRows, { timeframe: 'year', multiplier: 3 }).map(candleKey)
assert.deepEqual(threeYear[0], { date: '2023-12-29', open: 80, high: 115, low: 75, close: 110, volume: 300 })
assert.deepEqual(threeYear[1], { date: '2026-01-05', open: 112, high: 155, low: 105, close: 152, volume: 2_500 })

const threeYearSubset = resampleOhlcv(yearlyRows.filter((row) => row.date >= '2024-01-01'), {
  timeframe: 'year',
  multiplier: 3,
}).map(candleKey)
assert.deepEqual(threeYearSubset, threeYear.slice(1))

const fiveYear = resampleOhlcv(yearlyRows, { timeframe: 'year', multiplier: 5 }).map(candleKey)
assert.deepEqual(fiveYear[0], { date: '2024-12-30', open: 80, high: 140, low: 75, close: 135, volume: 1_000 })
assert.deepEqual(fiveYear[1], { date: '2026-01-05', open: 136, high: 155, low: 120, close: 152, volume: 1_800 })

const fiveYearSubset = resampleOhlcv(yearlyRows.filter((row) => row.date >= '2025-01-01'), {
  timeframe: 'year',
  multiplier: 5,
}).map(candleKey)
assert.deepEqual(fiveYearSubset, fiveYear.slice(1))

assert.equal(parseInterval('5y'), '5Y')
assert.equal(intervalLabel('5Y'), '5年足')
assert.equal(specToIntervalCode({ timeframe: 'year', multiplier: 5 }), '5Y')
assert.deepEqual(defaultMaLinesForInterval('5Y'), [3, 5, 10])

// 全期間チャート (fullHistory) は暦で区切れる足をサーバーで足にしてから受け取り、
// 画面側でもう一度 resampleOhlcv する。2 回目で足が変わらないことを確かめる。
const longDates = getJpTradingDates('2019-01-01', '2026-12-31')
const longRows: OHLCV[] = longDates.map((date, index) => {
  const base = 100 + Math.sin(index / 17) * 20 + index * 0.05
  return { date, open: base, high: base + 3 + (index % 5), low: base - 2 - (index % 3), close: base + 1, volume: 1_000 + index, adjustedClose: base + 1 }
})
for (const option of CHART_INTERVAL_OPTIONS) {
  if (option.code === 'D' || option.code === '2Y' || requiresTradingSessionCalendar(option.spec)) continue
  const spec = intervalToSpec(option.code)
  const once = resampleOhlcv(longRows, spec)
  assert.ok(once.length < longRows.length, `${option.code} groups daily rows`)
  assert.deepEqual(resampleOhlcv(once, spec), once, `${option.code} bars are unchanged by a second resample`)
}

const chartSource = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')
assert.match(chartSource('components/charts/CandlestickChart.tsx'), /const serverInterval = fullHistory && !needsMarketCalendar && effectiveInterval !== 'D'/)
assert.match(chartSource('components/charts/CandlestickChart.tsx'), /if \(serverInterval\) query\.set\('interval', serverInterval\)/)
assert.match(chartSource('app/sector-etfs/[ticker]/page.tsx'), /interval="M"[^\n]*fullHistory \/>/)
assert.match(chartSource('app/commodities/[market]/[ticker]/page.tsx'), /interval="M"[^\n]*fullHistory \/>/)
assert.match(chartSource('components/earnings/EarningsStockChartDisclosure.tsx'), /fullHistory=\{interval === 'M'\}/)
assert.match(chartSource('app/us/sector-etfs/[ticker]/page.tsx'), /historyData=\{detail\.monthlyHistory\}\s+initialVisiblePeriod="all"/)
assert.doesNotMatch(chartSource('components/stock-preview/StockPreviewTrigger.tsx'), /fullHistory|historyPeriod/, 'the stock popup keeps its own period')

Promise.all(pending).then(() => console.log('timeframe resampling tests passed')).catch((error) => {
  console.error(error)
  process.exit(1)
})
