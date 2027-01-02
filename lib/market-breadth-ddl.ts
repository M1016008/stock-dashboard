// lib/market-breadth-ddl.ts
// market_breadth_daily の形（lib/db/migrate.ts も読むので、ほかの lib を import しない。循環を作らないため）。
// 列の並びは lib/market-breadth.ts の行の作り方と同じ。線は lib/market-today.ts の MARKET_TODAY_MA_KEYS、
// 6 本の線は lib/market-hero.ts の MARKET_HERO_AXES の順（試験で同じことを確かめる）。

export const MARKET_BREADTH_AXIS_KEYS = ['da', 'db', 'wa', 'wb', 'ma', 'mb'] as const
export const MARKET_BREADTH_MA_PERIODS = ['5', '25', '75', '150', '300'] as const

/** 値の列（market・date・basis・computed_at 以外）。並びは表の列の並び */
export const MARKET_BREADTH_VALUE_COLUMNS = [
  'previous_date', 'universe', 'excluded',
  'advances', 'declines', 'unchanged',
  ...MARKET_BREADTH_MA_PERIODS.flatMap((period) => [`above_${period}`, `counted_${period}`] as const),
  'new_highs', 'new_lows', 'highs_lows_counted',
  ...MARKET_BREADTH_AXIS_KEYS.flatMap((axis) => [`s1_${axis}`, `s4_${axis}`, `decided_${axis}`] as const),
] as const
export type MarketBreadthColumn = (typeof MARKET_BREADTH_VALUE_COLUMNS)[number]

// 表。lib/db/migrate.ts と、作る処理（本番は SKIP_SCHEMA_ENSURE=1 で migrate が動かない）の過去分の両方が使う
export const MARKET_BREADTH_DDL = [
  `CREATE TABLE IF NOT EXISTS market_breadth_daily (
    market TEXT NOT NULL,
    date TEXT NOT NULL,
    ${MARKET_BREADTH_VALUE_COLUMNS.map((column) => `${column} ${column === 'previous_date' ? 'TEXT' : 'INTEGER'}`).join(',\n    ')},
    basis TEXT NOT NULL,
    computed_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (market, date)
  )`,
] as const
