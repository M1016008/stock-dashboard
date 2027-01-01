// 日経平均の内訳の表 4 つ（設計書 5 章、plan-20261230/nikkei-breakdown）。lib/db/migrate.ts と、作る道具
// （scripts/batch-index-breakdown.ts。本番は SKIP_SCHEMA_ENSURE=1 で migrate が動かない）の両方が使う。
// 日経のファイルそのものは入れない。中身を取り出して入れる。係数・除数は画面にも API にも出さない。

export const INDEX_BREAKDOWN_INDEX_ID = 'nk225'
// 計算のやり方の版。変えたら作り直す（index_constituent_daily.basis。読む側は版の違う日を出さない）。
export const INDEX_BREAKDOWN_BASIS = 'nk225_chain_v1'

export const INDEX_BREAKDOWN_DDL = [
  `CREATE TABLE IF NOT EXISTS index_constituent_periods (
    index_id TEXT NOT NULL,
    ticker TEXT NOT NULL,
    valid_from TEXT NOT NULL,
    valid_to TEXT,
    price_factor REAL NOT NULL,
    cap_ratio REAL,
    effective_factor REAL NOT NULL,
    factor_basis TEXT NOT NULL,
    date_basis TEXT NOT NULL,
    source_name TEXT,
    source_fetch_id INTEGER,
    note TEXT,
    PRIMARY KEY (index_id, ticker, valid_from)
  )`,
  `CREATE INDEX IF NOT EXISTS index_constituent_periods_from_idx ON index_constituent_periods(index_id, valid_from)`,
  `CREATE INDEX IF NOT EXISTS index_constituent_periods_to_idx ON index_constituent_periods(index_id, valid_to)`,
  `CREATE TABLE IF NOT EXISTS index_source_fetches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    index_id TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    url TEXT,
    requested_at INTEGER NOT NULL,
    finished_at INTEGER,
    http_status INTEGER,
    content_type TEXT,
    last_modified TEXT,
    bytes INTEGER,
    sha256 TEXT,
    data_as_of TEXT,
    rows INTEGER,
    status TEXT NOT NULL,
    error TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS index_source_fetches_kind_idx ON index_source_fetches(index_id, source_kind, requested_at)`,
  `CREATE TABLE IF NOT EXISTS index_official_daily (
    index_id TEXT NOT NULL,
    date TEXT NOT NULL,
    open REAL,
    high REAL,
    low REAL,
    close REAL NOT NULL,
    source_fetch_id INTEGER,
    PRIMARY KEY (index_id, date)
  )`,
  `CREATE TABLE IF NOT EXISTS index_constituent_daily (
    index_id TEXT NOT NULL,
    date TEXT NOT NULL,
    ticker TEXT NOT NULL,
    price REAL,
    base_price REAL,
    adj_factor REAL,
    price_status TEXT NOT NULL,
    factor REAL,
    contribution_points REAL,
    divisor REAL,
    basis TEXT NOT NULL,
    computed_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (index_id, date, ticker)
  )`,
  `CREATE INDEX IF NOT EXISTS index_constituent_daily_ticker_idx ON index_constituent_daily(index_id, ticker, date)`,
] as const

export const INDEX_BREAKDOWN_TABLES = ['index_constituent_periods', 'index_source_fetches', 'index_official_daily', 'index_constituent_daily'] as const
