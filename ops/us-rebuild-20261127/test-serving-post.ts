// Fixture for test-serving-post.sh (throwaway DB only): a small US analytics DB shaped like the rebuilt one.
//   setup <db>:            schema (lib/db/migrate ensureSchema) and 830 trading days for 3 active tickers.
//   drop-evidence <db>:    remove the evidence of the second-newest date that has evidence (check must notice).
//   interrupt <db> <keep>: the state after the 12/11 stop: the three result indexes dropped, results kept only for
//                          the newest <keep> serving dates, evidence and details emptied.
import { createClient } from '@libsql/client'
import { ensureSchema } from '@/lib/db/migrate'
import { isUsMarketTradingDate } from '@/lib/server/us-data-freshness'

const HORIZONS = [5, 10, 20, 40, 60, 90, 200]
const TICKERS = ['AAA', 'BBB', 'CCC']
const DAYS = 830

function tradingDays(): string[] {
  const out: string[] = []
  const day = new Date(Date.UTC(2023, 0, 3))
  while (out.length < DAYS) {
    const iso = day.toISOString().slice(0, 10)
    if (isUsMarketTradingDate(iso)) out.push(iso)
    day.setUTCDate(day.getUTCDate() + 1)
  }
  return out
}

async function setup(dbPath: string) {
  const db = createClient({ url: `file:${dbPath}` })
  await ensureSchema(db)
  const days = tradingDays()
  const stmts: { sql: string; args: (string | number | null)[] }[] = []
  for (const [k, ticker] of [...TICKERS, 'OLD'].entries()) {
    stmts.push({ sql: `INSERT INTO ticker_universe (ticker, name, active) VALUES (?, ?, ?)`, args: [ticker, `${ticker} Inc`, ticker === 'OLD' ? 0 : 1] })
    stmts.push({ sql: `INSERT INTO sector_master (ticker, sector_large, sector_small, updated_at) VALUES (?, 'Tech', 'Software', '2026-01-01')`, args: [ticker] })
    const closes = days.map((_, i) => 100 + 10 * Math.sin((i + 7 * k) / 9) + i * 0.05)
    days.forEach((date, i) => {
      const c = closes[i]
      stmts.push({ sql: `INSERT INTO ohlcv_daily (ticker, date, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?)`, args: [ticker, date, c, c * 1.01, c * 0.99, c, 1000 + i] })
      const signal = i >= DAYS - 40 && i % 2 === 0 ? 'MA_UP' : null
      stmts.push({ sql: `INSERT INTO model_features (ticker, date, pattern_code, close, volume, signal_codes) VALUES (?, ?, ?, ?, ?, ?)`, args: [ticker, date, '111111', c, 1000 + i, signal] })
      if (signal) {
        stmts.push({ sql: `INSERT INTO technical_signals (ticker, date, timescale, ma_period, signal_code, signal_strength, direction, label) VALUES (?, ?, 'D', 25, 'MA_UP', 'strong', 'up', 'MA up')`, args: [ticker, date] })
      }
      for (const h of HORIZONS) {
        if (i + h >= DAYS) continue
        const window = closes.slice(i + 1, i + h + 1)
        const max = Math.max(...window); const min = Math.min(...window)
        const pct = (v: number) => (v / c - 1) * 100
        stmts.push({
          sql: `INSERT INTO forward_extrema (ticker, date, horizon_days, return_pct, max_return_pct, max_return_date, days_to_max, min_return_pct, min_return_date, days_to_min, hit_10, hit_20, hit_40) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [ticker, date, h, pct(closes[i + h]), pct(max), days[i + 1 + window.indexOf(max)], window.indexOf(max) + 1, pct(min), days[i + 1 + window.indexOf(min)], window.indexOf(min) + 1, pct(max) >= 10 ? 1 : 0, pct(max) >= 20 ? 1 : 0, 0],
        })
      }
    })
  }
  for (let i = 0; i < stmts.length; i += 2000) await db.batch(stmts.slice(i, i + 2000), 'write')
  console.log(`setup: ${days[0]}..${days[days.length - 1]} (${days.length} days)`)
}

async function interrupt(dbPath: string, keep: number) {
  const db = createClient({ url: `file:${dbPath}` })
  for (const name of ['serving_backtest_results_sort_idx', 'serving_backtest_results_horizon_date_idx', 'serving_backtest_results_ticker_idx']) {
    await db.execute(`DROP INDEX IF EXISTS ${name}`)
  }
  await db.execute({
    sql: `DELETE FROM serving_backtest_results WHERE date NOT IN (SELECT date FROM serving_backtest_dates ORDER BY date DESC LIMIT ?)`,
    args: [keep],
  })
  await db.execute(`DELETE FROM serving_signal_evidence`)
  await db.execute(`DELETE FROM serving_backtest_details`)
  const n = await db.execute(`SELECT COUNT(DISTINCT date) AS n FROM serving_backtest_results`)
  console.log(`interrupt: results kept for ${n.rows[0].n} dates, indexes dropped, evidence and details emptied`)
}

async function dropEvidence(dbPath: string) {
  const db = createClient({ url: `file:${dbPath}` })
  const dates = await db.execute(`SELECT DISTINCT date FROM serving_signal_evidence ORDER BY date DESC LIMIT 2`)
  const date = String(dates.rows[1].date)
  await db.execute({ sql: `DELETE FROM serving_signal_evidence WHERE date = ?`, args: [date] })
  console.log(`drop-evidence: removed ${date}`)
}

const [mode, dbPath, keep] = process.argv.slice(2)
const job = mode === 'setup' ? setup(dbPath) : mode === 'interrupt' ? interrupt(dbPath, Number(keep))
  : mode === 'drop-evidence' ? dropEvidence(dbPath) : null
if (!job) throw new Error('usage: setup <db> | interrupt <db> <keep> | drop-evidence <db>')
job.then(() => process.exit(0)).catch((error) => { console.error(error); process.exit(1) })
