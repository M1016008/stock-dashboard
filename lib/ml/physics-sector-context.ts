// The physics feature job looks up the sector context only by (date, '17' | '33', the ticker's sector name, or
// '未分類' when it has none). Loading just those sectors for the tickers of a run gives the same lookups while a full
// history table (every date x every sector) no longer has to fit in memory at once.
export const UNCLASSIFIED_SECTOR = '未分類'

export type PhysicsSectorMeta = { sector17Name: string; sector33Name: string }

export function physicsSectorNames(
  tickers: readonly string[],
  metaByTicker: ReadonlyMap<string, PhysicsSectorMeta>,
): { sector17: string[]; sector33: string[] } {
  const sector17 = new Set<string>()
  const sector33 = new Set<string>()
  for (const ticker of tickers) {
    const meta = metaByTicker.get(ticker)
    sector17.add(meta?.sector17Name ?? UNCLASSIFIED_SECTOR)
    sector33.add(meta?.sector33Name ?? UNCLASSIFIED_SECTOR)
  }
  return { sector17: [...sector17].sort(), sector33: [...sector33].sort() }
}

export function physicsSectorContextQuery(names: { sector17: string[]; sector33: string[] }): { sql: string; args: string[] } {
  const parts: string[] = []
  const args: string[] = []
  for (const [type, values] of [['17', names.sector17], ['33', names.sector33]] as const) {
    if (values.length === 0) continue
    parts.push(`(sector_type = ? AND sector_name IN (${values.map(() => '?').join(', ')}))`)
    args.push(type, ...values)
  }
  const where = parts.length > 0 ? parts.join(' OR ') : '0'
  return {
    sql: `SELECT date, sector_type, sector_name, return_5, return_20, rank_pct FROM ml_sector_context_features WHERE ${where}`,
    args,
  }
}
