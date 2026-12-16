// The physics feature job looks up the sector context only by (date, '17' | '33', the ticker's sector name, or
// '未分類' when it has none), and only on the dates it writes. Loading just those sectors, date by date as the tickers
// need them, gives the same lookups while a full history table (every date x every sector) no longer has to fit in
// memory: a daily run (last 2 dates) reads a few thousand rows instead of millions.
export const UNCLASSIFIED_SECTOR = '未分類'
export const PHYSICS_SECTOR_DATE_CHUNK = 500

export type PhysicsSectorMeta = { sector17Name: string; sector33Name: string }
export type PhysicsSectorNames = { sector17: string[]; sector33: string[] }
export type PhysicsSectorRow = {
  date: string
  sector_type: string
  sector_name: string
  return_5: number | null
  return_20: number | null
  rank_pct: number | null
}

export function physicsSectorNames(
  tickers: readonly string[],
  metaByTicker: ReadonlyMap<string, PhysicsSectorMeta>,
): PhysicsSectorNames {
  const sector17 = new Set<string>()
  const sector33 = new Set<string>()
  for (const ticker of tickers) {
    const meta = metaByTicker.get(ticker)
    sector17.add(meta?.sector17Name ?? UNCLASSIFIED_SECTOR)
    sector33.add(meta?.sector33Name ?? UNCLASSIFIED_SECTOR)
  }
  return { sector17: [...sector17].sort(), sector33: [...sector33].sort() }
}

// Always bounded by date: the primary key (date, sector_type, sector_name) is searched, never the whole table.
export function physicsSectorContextQuery(names: PhysicsSectorNames, dates: readonly string[]): { sql: string; args: string[] } {
  const parts: string[] = []
  const args: string[] = [...dates]
  for (const [type, values] of [['17', names.sector17], ['33', names.sector33]] as const) {
    if (values.length === 0) continue
    parts.push(`(sector_type = ? AND sector_name IN (${values.map(() => '?').join(', ')}))`)
    args.push(type, ...values)
  }
  const where = dates.length > 0 && parts.length > 0
    ? `date IN (${dates.map(() => '?').join(', ')}) AND (${parts.join(' OR ')})`
    : '0'
  return {
    sql: `SELECT date, sector_type, sector_name, return_5, return_20, rank_pct FROM ml_sector_context_features WHERE ${where}`,
    args: where === '0' ? [] : args,
  }
}

// Adds the rows of the dates not loaded yet to `rows` (key: date \t type \t name) and returns how many were added.
export async function loadPhysicsSectorDates(
  read: (sql: string, args: string[]) => Promise<PhysicsSectorRow[]>,
  names: PhysicsSectorNames,
  dates: readonly string[],
  loaded: Set<string>,
  rows: Map<string, PhysicsSectorRow>,
  chunkSize = PHYSICS_SECTOR_DATE_CHUNK,
): Promise<number> {
  const missing = [...new Set(dates)].filter((date) => !loaded.has(date))
  let added = 0
  for (let start = 0; start < missing.length; start += chunkSize) {
    const chunk = missing.slice(start, start + chunkSize)
    const query = physicsSectorContextQuery(names, chunk)
    for (const row of await read(query.sql, query.args)) {
      rows.set(`${row.date}\t${row.sector_type}\t${row.sector_name}`, row)
      added += 1
    }
    for (const date of chunk) loaded.add(date)
  }
  return added
}
