// The physics feature job loads only the sectors of its tickers, and only the dates it writes: every lookup it makes
// gives the same row as loading the whole table, and no query reads the table without a date bound (throwaway DB only).
import { createClient } from '@libsql/client'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  loadPhysicsSectorDates,
  physicsSectorContextQuery,
  physicsSectorNames,
  UNCLASSIFIED_SECTOR,
  type PhysicsSectorRow,
} from '@/lib/ml/physics-sector-context'

async function main(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-physics-sector-'))
  const client = createClient({ url: `file:${path.join(directory, 'context.db')}` })
  try {
    // Same keys as lib/db/migrate.ts (checked below).
    await client.execute(`CREATE TABLE ml_sector_context_features (
      date TEXT NOT NULL, sector_type TEXT NOT NULL, sector_name TEXT NOT NULL,
      return_5 REAL, return_20 REAL, rank_pct REAL, PRIMARY KEY (date, sector_type, sector_name))`)
    await client.execute('CREATE INDEX ml_sector_context_features_rank_idx ON ml_sector_context_features(date, sector_type, rank_pct)')
    const sectors = ['Tech', 'Energy', 'Utilities', UNCLASSIFIED_SECTOR, "O'Brien & Co"]
    const dates = ['2026-01-05', '2026-01-06', '2026-01-07']
    let value = 0
    for (const date of dates) {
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

    const key = (row: PhysicsSectorRow) => `${row.date}\t${row.sector_type}\t${row.sector_name}`
    const full = new Map(((await client.execute('SELECT date, sector_type, sector_name, return_5, return_20, rank_pct FROM ml_sector_context_features')).rows as unknown as PhysicsSectorRow[]).map((row) => [key(row), row]))
    const sqls: string[] = []
    const read = async (sql: string, args: string[]) => {
      sqls.push(sql)
      return (await client.execute({ sql, args })).rows as unknown as PhysicsSectorRow[]
    }

    // A daily run asks for its dates only: the rows of other dates are not read.
    const loaded = new Set<string>()
    const partial = new Map<string, PhysicsSectorRow>()
    assert.equal(await loadPhysicsSectorDates(read, names, ['2026-01-06', '2026-01-07', '2026-01-07'], loaded, partial), 10)
    assert.equal(sqls.length, 1)
    assert.ok(![...partial.keys()].some((k) => k.startsWith('2026-01-05')))
    // Dates already loaded are not read again; only the new date is.
    assert.equal(await loadPhysicsSectorDates(read, names, ['2026-01-05', '2026-01-06'], loaded, partial), 5)
    assert.equal(sqls.length, 2)
    assert.ok(sqls[1].includes('date IN (?)'))
    assert.equal(await loadPhysicsSectorDates(read, names, dates, loaded, partial), 0)
    assert.equal(sqls.length, 2)

    // Every lookup the job makes for these tickers (as in batch-ml-physics-features.ts) gives the same row.
    for (const ticker of tickers) {
      const tickerMeta = meta.get(ticker)
      for (const date of [...dates, '2026-01-08']) {
        for (const lookup of [`${date}\t17\t${tickerMeta?.sector17Name ?? UNCLASSIFIED_SECTOR}`, `${date}\t33\t${tickerMeta?.sector33Name ?? UNCLASSIFIED_SECTOR}`]) {
          assert.deepEqual(partial.get(lookup), full.get(lookup), lookup)
        }
      }
    }
    // Only the needed sectors were loaded: 3 dates x (2 sectors of type 17 + 3 of type 33).
    assert.equal(partial.size, 15)
    assert.ok(![...partial.keys()].some((k) => k.includes('\tgics\t') || k.endsWith('\tUtilities')))

    // Many dates (a full history run) are read in chunks and give the same rows.
    const chunked = new Map<string, PhysicsSectorRow>()
    const before = sqls.length
    assert.equal(await loadPhysicsSectorDates(read, names, dates, new Set<string>(), chunked, 2), 15)
    assert.equal(sqls.length - before, 2)
    assert.deepEqual([...chunked.entries()].sort(), [...partial.entries()].sort())

    // No query reads the table without a date bound, and the date-leading primary key is searched.
    for (const sql of sqls) assert.match(sql, /WHERE date IN \(/)
    const probe = physicsSectorContextQuery(names, ['2026-01-06', '2026-01-07'])
    const plan = (await client.execute({ sql: `EXPLAIN QUERY PLAN ${probe.sql}`, args: probe.args })).rows.map((row) => String(row.detail)).join(' | ')
    assert.ok(!/SCAN ml_sector_context_features/.test(plan), plan)
    assert.match(plan, /SEARCH ml_sector_context_features/)
    // No sectors or no dates: nothing to load.
    for (const empty of [physicsSectorContextQuery({ sector17: [], sector33: [] }, dates), physicsSectorContextQuery(names, [])]) {
      assert.deepEqual(empty.args, [])
      assert.equal((await client.execute(empty)).rows.length, 0)
    }

    const migrate = fs.readFileSync(path.join(process.cwd(), 'lib/db/migrate.ts'), 'utf8')
    assert.match(migrate, /CREATE TABLE IF NOT EXISTS ml_sector_context_features \([^`]*PRIMARY KEY \(date, sector_type, sector_name\)/)
    const script = fs.readFileSync(path.join(process.cwd(), 'scripts/batch-ml-physics-features.ts'), 'utf8')
    assert.ok(script.includes('const contexts = await loadContextMaps(codes, metaByTicker)'))
    assert.ok(script.includes('const outputDates = rows.slice(firstIndex).map((row) => row.date).filter((date) => !END_DATE || date <= END_DATE)'))
    assert.ok(script.includes('contexts.sectorNames, outputDates, contexts.sectorDates, contexts.sector'))
    assert.ok(script.indexOf('await loadPhysicsSectorDates(') < script.indexOf('for (let i = firstIndex; i < rows.length; i += 1)'))
    assert.ok(!script.includes('ml_sector_context_features'), 'the job reads the sector context only through lib/ml/physics-sector-context.ts')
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
