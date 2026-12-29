// Tests lib/db/ohlcv-history-sql.ts: the EXISTS ... OFFSET form must select exactly the tickers that
// `(SELECT COUNT(*) FROM ohlcv_daily h WHERE h.ticker = t.ticker) >= minRows` selects, on libsql (the batch
// scripts) and on /usr/bin/sqlite3 (run-us-ml-job.ts), in memory only.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createClient } from '@libsql/client'
import { ohlcvHistoryAtLeastSql } from '@/lib/db/ohlcv-history-sql'

const counts = [0, 1, 2, 219, 220, 221]
const setup = `
  CREATE TABLE ohlcv_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (ticker, date));
  CREATE TABLE t (ticker TEXT PRIMARY KEY);
  ${counts.map((n) => `INSERT INTO t VALUES ('N${n}');
  WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${n})
  INSERT INTO ohlcv_daily SELECT 'N${n}', date('2020-01-01', '+' || i || ' days') FROM s WHERE ${n} > 0;`).join('\n')}
`
const minRowsCases = [-5, 0, 0.5, 1, 1.5, 2, 219, 219.5, 220, 221, 222]
const countSql = (minRows: number) => `SELECT group_concat(ticker, ',') AS v FROM (SELECT ticker FROM t WHERE (SELECT COUNT(*) FROM ohlcv_daily h WHERE h.ticker = t.ticker) >= ${minRows} ORDER BY ticker)`
const helperSql = (minRows: number) => `SELECT group_concat(ticker, ',') AS v FROM (SELECT ticker FROM t WHERE ${ohlcvHistoryAtLeastSql('t.ticker', minRows)} ORDER BY ticker)`

async function main() {
  const client = createClient({ url: ':memory:' })
  await client.executeMultiple(setup)
  for (const minRows of minRowsCases) {
    const expected = (await client.execute(countSql(minRows))).rows[0]?.v ?? null
    const actual = (await client.execute(helperSql(minRows))).rows[0]?.v ?? null
    assert.equal(actual, expected, `libsql minRows=${minRows}`)
    const cli = (sql: string) => {
      const result = spawnSync('/usr/bin/sqlite3', [':memory:'], { input: `${setup}\n${sql};\n`, encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      return result.stdout.trim()
    }
    assert.equal(cli(helperSql(minRows)), cli(countSql(minRows)), `sqlite3 minRows=${minRows}`)
  }
  assert.equal((await client.execute(helperSql(220))).rows[0]?.v, 'N220,N221')
  for (const bad of [Number.NaN, Infinity, -Infinity]) assert.throws(() => ohlcvHistoryAtLeastSql('t.ticker', bad), RangeError)
  assert.throws(() => ohlcvHistoryAtLeastSql('ticker); DROP TABLE t; --', 1), /Unsafe/)
  client.close()
  console.log(`ohlcv-history-sql: ${minRowsCases.length} thresholds x ${counts.length} tickers match COUNT(*) on libsql and sqlite3`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
