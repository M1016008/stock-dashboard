import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { execRun } from '@/lib/db/client'
import { GET as marketDates } from '@/app/api/market-dates/route'
import { GET as oldJpHexDates } from '@/app/api/hex/available-dates/route'
import { GET as oldUsHexDates } from '@/app/api/us/hex/available-dates/route'
import { GET as oldDashboardDates } from '@/app/api/dashboard/dates/route'
import { marketDatesUrl } from '@/lib/client/market-dates'
import { parseMarketDatesRequest } from '@/lib/server/market-dates'

const parse = (query: string) => parseMarketDatesRequest(new URLSearchParams(query))

// 問い合わせの読み方
assert.deepEqual(parse(''), { market: 'JP', kind: 'snapshot', limit: 5000, horizon: 40 })
assert.deepEqual(parse('market=jp&kind=dashboard'), { market: 'JP', kind: 'dashboard', limit: 10000, horizon: 40 })
assert.deepEqual(parse('market=us'), { market: 'US', kind: 'snapshot', limit: 500, horizon: 40 })
assert.equal((parse('market=us&limit=99999') as { limit: number }).limit, 5000)
assert.equal((parse('market=jp&limit=abc') as { limit: number }).limit, 5000)
assert.equal((parse('market=jp&limit=0') as { limit: number }).limit, 1)
assert.deepEqual(parse('market=jp&kind=backtest&horizon=7'), { market: 'JP', kind: 'backtest', limit: 5000, horizon: 40 })
assert.deepEqual(parse('market=jp&kind=backtest&horizon=90'), { market: 'JP', kind: 'backtest', limit: 5000, horizon: 90 })
assert.deepEqual(parse('market=us&kind=backtest&horizon=7'), { error: 'invalid_horizon' })
assert.deepEqual(parse('market=us&kind=backtest&horizon=10'), { market: 'US', kind: 'backtest', limit: 500, horizon: 10 })
assert.deepEqual(parse('market=us&kind=dashboard'), { error: 'invalid_kind' })
assert.deepEqual(parse('market=eu'), { error: 'invalid_market' })
assert.deepEqual(parse('kind=weekly'), { error: 'invalid_kind' })

assert.equal(marketDatesUrl({ market: 'jp' }), '/api/market-dates?market=jp&kind=snapshot')
assert.equal(marketDatesUrl({ market: 'us', kind: 'backtest', horizon: 40 }), '/api/market-dates?market=us&kind=backtest&horizon=40')

const request = (path: string) => new NextRequest(`http://127.0.0.1${path}`)
const json = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })

async function main() {
  assert.equal((await json(await marketDates(request('/api/market-dates?market=eu')))).status, 400)

  // 一時的な DB に日付を入れて、新しい API と古い API が同じ日付を返すことを確かめる
  await execRun(`CREATE TABLE IF NOT EXISTS serving_daily_snapshot_dates (date TEXT PRIMARY KEY, tickers INTEGER NOT NULL, computed_at INTEGER NOT NULL DEFAULT (unixepoch()))`)
  await execRun(`CREATE TABLE IF NOT EXISTS daily_snapshots (ticker TEXT NOT NULL, date TEXT NOT NULL)`)
  await execRun(`CREATE TABLE IF NOT EXISTS market_daily_snapshots (market TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL)`)
  for (const [date, tickers] of [['2026-12-16', 3], ['2026-12-17', 4], ['2026-12-18', 5]] as const) {
    await execRun(`INSERT INTO serving_daily_snapshot_dates (date, tickers) VALUES (?, ?)`, [date, tickers])
  }
  for (const [ticker, date] of [['7203', '2026-12-17'], ['7203', '2026-12-18'], ['6758', '2026-12-18']]) {
    await execRun(`INSERT INTO daily_snapshots (ticker, date) VALUES (?, ?)`, [ticker, date])
  }
  for (const [ticker, date] of [['AAPL', '2026-12-17'], ['AAPL', '2026-12-18'], ['MSFT', '2026-12-18']]) {
    await execRun(`INSERT INTO market_daily_snapshots (market, ticker, date) VALUES ('US', ?, ?)`, [ticker, date])
  }

  const jp = await json(await marketDates(request('/api/market-dates?market=jp')))
  assert.equal(jp.status, 200)
  assert.equal(jp.body.market, 'JP')
  assert.equal(jp.body.latest, '2026-12-18')
  assert.deepEqual(jp.body.dates, [{ date: '2026-12-18', tickers: 5 }, { date: '2026-12-17', tickers: 4 }, { date: '2026-12-16', tickers: 3 }])
  assert.deepEqual((await json(await oldJpHexDates(request('/api/hex/available-dates')))).body, { success: true, dates: jp.body.dates })

  const dashboard = await json(await marketDates(request('/api/market-dates?market=jp&kind=dashboard')))
  assert.deepEqual(dashboard.body.dates, [{ date: '2026-12-18', tickers: null }, { date: '2026-12-17', tickers: null }])
  assert.deepEqual((await json(await oldDashboardDates(request('/api/dashboard/dates')))).body, { dates: dashboard.body.dates })

  const us = await json(await marketDates(request('/api/market-dates?market=us&limit=10')))
  assert.equal(us.body.latest, '2026-12-18')
  assert.deepEqual(us.body.dates, [{ date: '2026-12-18', tickers: 2 }, { date: '2026-12-17', tickers: 1 }])
  const oldUs = (await json(await oldUsHexDates(request('/api/us/hex/available-dates?limit=10')))).body
  assert.deepEqual({ market: oldUs.market, dates: oldUs.dates, cache: oldUs.cache }, { market: 'US', dates: us.body.dates, cache: 'hit' })

  // 画面は新しい API だけを呼ぶ。古い 5 本は残すが、SQL は lib/server/market-dates.ts の 1 か所だけ
  const callers = [
    'app/screener/page.tsx',
    'components/hex/HexStageMapView.tsx',
    'components/hex/HexDateSelector.tsx',
    'components/dashboard/DashboardDateSelector.tsx',
    'components/us/UsDashboardShell.tsx',
    'app/backtest/page.tsx',
    'components/us/backtest/UsBacktestExplorer.tsx',
  ]
  for (const file of callers) {
    const source = readFileSync(file, 'utf8')
    assert.match(source, /from '@\/lib\/client\/market-dates'/, file)
    assert.doesNotMatch(source, /\/api\/(us\/)?hex\/available-dates|\/api\/dashboard\/dates|\/api\/(us\/)?backtest\/dates/, file)
  }
  for (const file of ['app/api/hex/available-dates/route.ts', 'app/api/us/hex/available-dates/route.ts', 'app/api/backtest/dates/route.ts']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /SELECT/, file)
  }

  console.log('market-dates tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
