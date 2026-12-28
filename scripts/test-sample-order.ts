// lib/ml/sample-order.ts の試験（12/28 オーナーの指摘: 米国株の ticker は CAST すると 0 になり、LIMIT が年初の数日だけを選んでいた）。
// - 数字の銘柄（日本株）の鍵は、元の式（aad6b3a の batch-ml-train.ts:183 ほか 5 か所）とすべての行で同じ。
// - 英字の銘柄（米国株）は、元の式では年初の数日だけ、新しい式では銘柄と日付に散らばる。
// - 入れた順によらず、毎回同じ行を選ぶ。
// 銘柄と日付は作ったもの（日本株は 4 桁と英字入りの 4 文字、米国株は 1〜6 文字の英字と - .）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createClient, type Client } from '@libsql/client'
import { sampleKeySql, sampleOrderSql } from '@/lib/ml/sample-order'

if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test' || !process.env.STOCKBOARD_DB_PATH) {
  throw new Error('Run with npm run test:sample-order (the isolated test runtime)')
}
const database = process.env.STOCKBOARD_DB_PATH
const OLD_KEY = `((CAST(ticker AS INTEGER) * 1009 + CAST(strftime('%j', date) AS INTEGER) * 917) % 1000003)`

function weekdays(from: string, to: string): string[] {
  const days: string[] = []
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t)
    if (day.getUTCDay() !== 0 && day.getUTCDay() !== 6) days.push(day.toISOString().slice(0, 10))
  }
  return days
}

function usTickers(count: number): string[] {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const out = new Set<string>()
  let seed = 7
  while (out.size < count) {
    seed = (seed * 1103515245 + 12345) % 2147483648
    const length = 1 + (seed % 5)
    let name = ''
    for (let i = 0; i < length; i += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648
      name += letters[seed % 26]
    }
    if (seed % 17 === 0) name += seed % 2 ? '-B' : '.W'
    out.add(name)
  }
  return [...out]
}

async function open(tickers: string[], days: string[], reverse = false): Promise<Client> {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(database + suffix, { force: true })
  const client = createClient({ url: `file:${database}` })
  await client.execute('CREATE TABLE rows (ticker TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (ticker, date))')
  const pairs = tickers.flatMap((ticker) => days.map((date) => [ticker, date]))
  if (reverse) pairs.reverse()
  for (let i = 0; i < pairs.length; i += 400) {
    const part = pairs.slice(i, i + 400)
    await client.execute({ sql: `INSERT INTO rows (ticker, date) VALUES ${part.map(() => '(?, ?)').join(', ')}`, args: part.flat() })
  }
  return client
}

async function choose(client: Client, from: string, to: string, limit: number, order = sampleOrderSql('ticker', 'date')) {
  return (await client.execute({ sql: `SELECT ticker, date FROM rows WHERE date >= ? AND date < ? ${order} LIMIT ?`, args: [from, to, limit] }))
    .rows.map((row) => [String(row.ticker), String(row.date)] as const)
}

function counts(values: string[]): number[] {
  const map = new Map<string, number>()
  for (const value of values) map.set(value, (map.get(value) ?? 0) + 1)
  return [...map.values()]
}

async function main(): Promise<void> {
  // 1. 日本株: 鍵が元の式とすべての行で同じ（2024-12-31 は 366 日目）。1301 と 1301.T は鍵が同じなので、並びは日付と銘柄で決まる。
  const jp = [...Array.from({ length: 300 }, (_, i) => String(1301 + i * 29)), '1301.T', '130A', '285A', '7203.T', '72030']
  const jpDays = weekdays('2023-12-20', '2025-01-10')
  let client = await open(jp, jpDays)
  const differ = await client.execute(`SELECT COUNT(*) AS n, SUM(${OLD_KEY} <> ${sampleKeySql('ticker', 'date')}) AS d FROM rows`)
  assert.equal(Number(differ.rows[0].n), jp.length * jpDays.length)
  assert.equal(Number(differ.rows[0].d), 0, 'a JP key changed')
  const oldOrder = `ORDER BY ${OLD_KEY}, date, ticker`
  const jpBefore = await choose(client, '2024-01-01', '2025-01-01', 1_000_000, oldOrder)
  client.close()
  client = await open(jp, jpDays, true) // 入れた順を逆にしても、元の式と同じ並び
  assert.deepStrictEqual(await choose(client, '2024-01-01', '2025-01-01', 1_000_000), jpBefore)
  client.close()

  // 2. 米国株: 元の式は年初の数日だけ、新しい式は日付と銘柄に散らばる。
  const us = usTickers(800)
  const usDays = weekdays('2019-01-01', '2025-12-31')
  client = await open(us, usDays)
  const year = usDays.filter((day) => day.startsWith('2025'))
  const limit = 4000 // 1 年の行の約 1.9%（本番の 5,000 / 約 250 万に近い割合は少なすぎて散らばりを測れない）
  const before = await choose(client, '2025-01-01', '2026-01-01', limit, oldOrder)
  assert.ok(new Set(before.map(([, date]) => date)).size <= 5, 'the old key keeps only the first days of the year')
  assert.ok(before.every(([, date]) => date < '2025-01-10'))
  const after = await choose(client, '2025-01-01', '2026-01-01', limit)
  assert.equal(after.length, limit)
  const perDate = counts(after.map(([, date]) => date))
  const perTicker = counts(after.map(([ticker]) => ticker))
  const dateMean = limit / year.length
  const tickerMean = limit / us.length
  assert.ok(perDate.length >= year.length * 0.95, `dates drawn ${perDate.length}/${year.length}`)
  assert.ok(Math.max(...perDate) <= dateMean * 3, `rows on one date ${Math.max(...perDate)} (mean ${dateMean.toFixed(1)})`)
  assert.ok(perTicker.length >= us.length * 0.95, `tickers drawn ${perTicker.length}/${us.length}`)
  assert.ok(Math.max(...perTicker) <= tickerMean * 3, `rows of one ticker ${Math.max(...perTicker)} (mean ${tickerMean.toFixed(1)})`)
  // 何年もの範囲（walk-forward の学習の範囲）でも、年ごとの数がそろう。
  const multi = await choose(client, '2019-01-01', '2025-01-01', 12_000)
  const perYear = counts(multi.map(([, date]) => date.slice(0, 4)))
  assert.equal(perYear.length, 6)
  assert.ok(Math.max(...perYear) <= Math.min(...perYear) * 1.3, `rows per year ${perYear.join('/')}`)
  // 年が変わると選ぶ日も変わる（毎年同じ銘柄の同じ月日ばかりにならない）。
  const monthDays = new Set(multi.map(([ticker, date]) => `${ticker} ${date.slice(5)}`)).size
  assert.ok(monthDays >= multi.length * 0.8, `ticker and month-day pairs ${monthDays}/${multi.length}`)

  // 3. 入れた順によらず同じ行を選ぶ。
  client.close()
  client = await open(us, usDays, true)
  assert.deepStrictEqual(await choose(client, '2025-01-01', '2026-01-01', limit), after)
  client.close()

  console.log(`ok: sample-order (JP keys unchanged on ${jp.length * jpDays.length} rows; US 2025 sample: ${perDate.length}/${year.length} dates, ${perTicker.length}/${us.length} tickers, max ${Math.max(...perDate)} a date, ${Math.max(...perTicker)} a ticker; per year ${perYear.join('/')})`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
