// scripts/batch-weekly-ohlcv.ts
//
// 日次 OHLCV から週足ローソクを生成する。週末日付は、その週の最終取引日。
// ML/RL 用の特徴量や週足 MA シグナルの前提テーブル。

import { spawn, type ChildProcess } from 'node:child_process'
import { execAll, execBatch } from '@/lib/db/client'

type DailyBar = {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

type WeeklyBar = {
  ticker: string
  date: string
  week_start_date: string
  week_end_date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  ma_5: number | null
  ma_13: number | null
  ma_25: number | null
  ma_50: number | null
  ma_100: number | null
}

const MA_WINDOWS = [5, 13, 25, 50, 100] as const
const CHUNK = 400
const PROGRESS_EVERY = 100
const RECENT_DAYS = Number(process.env.BACKTEST_RECENT_DAYS ?? 0)
// The local libsql client keeps native memory for each statement it runs until the process ends (about 8 KB per
// written row; a full GC does not return it), so one process over every US ticker reached 47 GB on 2026-12-28. Like
// batch-technical-signals.ts, the driver runs the tickers in child processes, one chunk at a time.
// A setting that is not a positive whole number would leave the chunks empty or overlapping: use 50.
const CHUNK_SETTING = Number(process.env.WEEKLY_OHLCV_TICKER_CHUNK ?? 50)
const TICKER_PROCESS_CHUNK = Number.isInteger(CHUNK_SETTING) && CHUNK_SETTING > 0 ? CHUNK_SETTING : 50

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function weekStart(dateText: string): string {
  const date = new Date(`${dateText}T00:00:00Z`)
  const day = date.getUTCDay()
  const diff = day === 0 ? -6 : 1 - day
  date.setUTCDate(date.getUTCDate() + diff)
  return toIsoDate(date)
}

function average(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function buildWeekly(ticker: string, daily: DailyBar[]): WeeklyBar[] {
  const grouped = new Map<string, DailyBar[]>()
  for (const bar of daily) {
    const key = weekStart(bar.date)
    const group = grouped.get(key) ?? []
    group.push(bar)
    grouped.set(key, group)
  }

  const weeks: WeeklyBar[] = Array.from(grouped.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([start, bars]) => {
      const sorted = [...bars].sort((a, b) => a.date.localeCompare(b.date))
      const first = sorted[0]
      const last = sorted[sorted.length - 1]
      return {
        ticker,
        date: last.date,
        week_start_date: start,
        week_end_date: last.date,
        open: first.open,
        high: Math.max(...sorted.map((bar) => bar.high)),
        low: Math.min(...sorted.map((bar) => bar.low)),
        close: last.close,
        volume: sorted.reduce((sum, bar) => sum + Number(bar.volume ?? 0), 0),
        ma_5: null,
        ma_13: null,
        ma_25: null,
        ma_50: null,
        ma_100: null,
      }
    })

  for (let i = 0; i < weeks.length; i++) {
    for (const window of MA_WINDOWS) {
      if (i + 1 < window) continue
      const closes = weeks.slice(i + 1 - window, i + 1).map((bar) => bar.close)
      weeks[i][`ma_${window}` as keyof WeeklyBar] = average(closes) as never
    }
  }

  return weeks
}

async function tickers(): Promise<string[]> {
  if (process.env.WEEKLY_OHLCV_PROCESS_CHILD === '1') {
    // A child gets its tickers exactly as the parent read them (no split or trim), and never falls back to all of them.
    const given = JSON.parse(process.env.WEEKLY_OHLCV_CHILD_TICKERS ?? 'null') as unknown
    if (!Array.isArray(given) || given.length === 0 || !given.every((value) => typeof value === 'string')) {
      throw new Error('weekly_ohlcv child: WEEKLY_OHLCV_CHILD_TICKERS is not a list of tickers')
    }
    return given
  }
  const filter = process.env.TICKERS?.split(',').map((value) => value.trim()).filter(Boolean)
  if (filter && filter.length > 0) return filter
  const rows = await execAll<{ ticker: string }>(`SELECT ticker FROM ticker_universe WHERE active = 1 ORDER BY ticker`)
  return rows.map((row) => row.ticker)
}

async function insertWeekly(rows: WeeklyBar[]): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    await execBatch(rows.slice(i, i + CHUNK).map((row) => ({
      sql: `
        INSERT OR REPLACE INTO weekly_ohlcv
          (ticker, date, week_start_date, week_end_date, open, high, low, close, volume, ma_5, ma_13, ma_25, ma_50, ma_100, computed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
      `,
      args: [
        row.ticker,
        row.date,
        row.week_start_date,
        row.week_end_date,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume,
        row.ma_5,
        row.ma_13,
        row.ma_25,
        row.ma_50,
        row.ma_100,
      ],
    })))
  }
}

// SIGTERM or SIGINT to the parent goes to the running child too, and the parent ends after it (Codex 12/30: a child left
// running after its parent could write while a new run starts).
let activeChild: ChildProcess | null = null
let stopSignal: NodeJS.Signals | null = null
function forwardSignals(): void {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      stopSignal = signal
      if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) activeChild.kill(signal)
      else {
        console.error(`weekly_ohlcv stopped by ${signal} between chunks`)
        process.exit(1)
      }
    })
  }
}

async function runInTickerProcesses(codes: string[]): Promise<void> {
  const started = Date.now()
  forwardSignals()
  for (let offset = 0; offset < codes.length; offset += TICKER_PROCESS_CHUNK) {
    const chunk = codes.slice(offset, offset + TICKER_PROCESS_CHUNK)
    await new Promise<void>((resolve, reject) => {
      const { TICKERS: _parentFilter, ...parentEnv } = process.env
      const child = spawn(process.execPath, [...process.execArgv, process.argv[1]], {
        env: { ...parentEnv, WEEKLY_OHLCV_CHILD_TICKERS: JSON.stringify(chunk), WEEKLY_OHLCV_PROCESS_CHILD: '1', SKIP_SCHEMA_ENSURE: '1' },
        stdio: 'inherit',
      })
      activeChild = child
      child.once('error', reject)
      child.once('exit', (code, signal) => {
        activeChild = null
        if (stopSignal) {
          reject(new Error(`weekly_ohlcv stopped by ${stopSignal} (the running child stopped too, at ${chunk[0]}..${chunk.at(-1)})`))
          return
        }
        if (code === 0) resolve()
        else reject(new Error(`weekly_ohlcv ticker process failed at ${chunk[0]}..${chunk.at(-1)}: code=${code ?? 'null'} signal=${signal ?? 'none'}`))
      })
    })
    const elapsed = ((Date.now() - started) / 60000).toFixed(1)
    console.log(`weekly_ohlcv chunk complete: ${offset + chunk.length}/${codes.length} tickers, elapsed=${elapsed}m`)
  }
}

async function main() {
  const codes = await tickers()
  if (!process.env.TICKERS && process.env.WEEKLY_OHLCV_PROCESS_CHILD !== '1') {
    console.log(`weekly_ohlcv bounded-memory driver: ${codes.length} tickers, chunk=${TICKER_PROCESS_CHUNK}, recent_days=${RECENT_DAYS || 'all'}`)
    await runInTickerProcesses(codes)
    console.log(`weekly_ohlcv complete: bounded-memory chunks=${Math.ceil(codes.length / TICKER_PROCESS_CHUNK)}`)
    return
  }
  let total = 0
  const started = Date.now()
  console.log(`weekly_ohlcv build: ${codes.length} tickers, recent_days=${RECENT_DAYS || 'all'}`)

  for (const [index, ticker] of codes.entries()) {
    const daily = await execAll<DailyBar>(
      `SELECT date, open, high, low, close, volume FROM ohlcv_daily WHERE ticker = ? ORDER BY date`,
      [ticker],
    )
    const cutoffDate = RECENT_DAYS > 0 && daily.length > RECENT_DAYS
      ? daily[daily.length - RECENT_DAYS].date
      : null
    const weekly = buildWeekly(ticker, daily)
    const targetWeeks = cutoffDate ? weekly.filter((row) => row.date >= cutoffDate) : weekly
    await insertWeekly(targetWeeks)
    total += targetWeeks.length

    if ((index + 1) % PROGRESS_EVERY === 0 || index === codes.length - 1) {
      const elapsed = ((Date.now() - started) / 60000).toFixed(1)
      console.log(`[${index + 1}/${codes.length}] ${ticker}: ${targetWeeks.length}/${weekly.length} weeks, total=${total}, elapsed=${elapsed}m`)
    }
  }

  // A child's own line differs: "weekly_ohlcv complete:" is the whole run's, once (the operators count it).
  console.log(`weekly_ohlcv ${process.env.WEEKLY_OHLCV_PROCESS_CHILD === '1' ? 'child complete' : 'complete'}: ${total} rows`)
}

main().then(() => {
  process.exit(0)
}).catch((error) => {
  console.error('batch-weekly-ohlcv failed:', error)
  process.exit(1)
})
