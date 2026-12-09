// The physics feature job loads only the sectors of its tickers: every lookup it makes gives the same row as loading the
// whole table (throwaway DB only).
import { createClient } from '@libsql/client'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { physicsSectorContextQuery, physicsSectorNames, UNCLASSIFIED_SECTOR } from '@/lib/ml/physics-sector-context'

type Row = { date: string; sector_type: string; sector_name: string; return_5: number | null; return_20: number | null; rank_pct: number | null }

async function main(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-physics-sector-'))
  const client = createClient({ url: `file:${path.join(directory, 'context.db')}` })
  try {
    await client.execute(`CREATE TABLE ml_sector_context_features (
      date TEXT NOT NULL, sector_type TEXT NOT NULL, sector_name TEXT NOT NULL,
      return_5 REAL, return_20 REAL, rank_pct REAL, PRIMARY KEY (date, sector_type, sector_name))`)
    const sectors = ['Tech', 'Energy', 'Utilities', UNCLASSIFIED_SECTOR, "O'Brien & Co"]
    let value = 0
    for (const date of ['2026-01-05', '2026-01-06']) {
      for (const type of ['17', '33', 'gics']) {
        for (const name of sectors) {
          value += 1
          await client.execute({ sql: 'INSERT INTO ml_sector_context_features VALUES (?, ?, ?, ?, ?, ?)', args: [date, type, name, value, value * 2, value / 100] })
        }
      }
    }
    const meta = new Map([
      ['AAA', { sector17Name: 'Tech', sector33Name: "O'Brien & Co" }],
      ['BBB', { sector17Name: UNCLASSIFIED_SECTOR, sector33Name: 'Energy' }],
      ['ZZZ', { sector17Name: 'Utilities', sector33Name: 'Utilities' }],
    ])
    const tickers = ['AAA', 'BBB', 'NOMETA']
    const names = physicsSectorNames(tickers, meta)
    assert.deepEqual(names, { sector17: [UNCLASSIFIED_SECTOR, 'Tech'].sort(), sector33: ['Energy', "O'Brien & Co", UNCLASSIFIED_SECTOR].sort() })

    const key = (row: Row) => `${row.date}\t${row.sector_type}\t${row.sector_name}`
    const full = new Map(((await client.execute('SELECT date, sector_type, sector_name, return_5, return_20, rank_pct FROM ml_sector_context_features')).rows as unknown as Row[]).map((row) => [key(row), row]))
    const query = physicsSectorContextQuery(names)
    const partial = new Map(((await client.execute({ sql: query.sql, args: query.args })).rows as unknown as Row[]).map((row) => [key(row), row]))

    // Every lookup the job makes for these tickers (as in batch-ml-physics-features.ts) gives the same row.
    for (const ticker of tickers) {
      const tickerMeta = meta.get(ticker)
      for (const date of ['2026-01-05', '2026-01-06', '2026-01-07']) {
        for (const lookup of [`${date}\t17\t${tickerMeta?.sector17Name ?? UNCLASSIFIED_SECTOR}`, `${date}\t33\t${tickerMeta?.sector33Name ?? UNCLASSIFIED_SECTOR}`]) {
          assert.deepEqual(partial.get(lookup), full.get(lookup), lookup)
        }
      }
    }
    // Only the needed sectors were loaded: 2 dates x (2 sectors of type 17 + 3 of type 33).
    assert.equal(partial.size, 10)
    assert.ok(![...partial.keys()].some((k) => k.includes('\tgics\t') || k.endsWith('\tUtilities')))
    // No tickers: nothing to load.
    assert.equal(((await client.execute(physicsSectorContextQuery({ sector17: [], sector33: [] }))).rows).length, 0)

    const script = fs.readFileSync(path.join(process.cwd(), 'scripts/batch-ml-physics-features.ts'), 'utf8')
    assert.ok(script.includes('const contexts = await loadContextMaps(codes, metaByTicker)'))
    assert.ok(script.includes("contexts.sector.get(`${row.date}\\t17\\t${meta?.sector17Name ?? '未分類'}`)"))
    assert.ok(script.includes("sector33Name: row.sector33_name?.trim() || '未分類'"))
    console.log('ml physics sector context: ok')
  } finally {
    client.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
