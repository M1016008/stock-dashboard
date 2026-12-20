import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  countTurnoverBands,
  customTurnoverIdFromInput,
  formatTurnover,
  inTurnoverRange,
  parseTurnoverSelection,
} from '@/lib/turnover-bands'
import {
  dashboardIndustryOptions,
  dashboardIndustryValue,
} from '@/lib/dashboard-trade-signal-filters'

const rows = [
  { market: 'JP', side: 'buy', industry17: '素材・化学', industry33: '化学' },
  { market: 'JP', side: 'buy', industry17: '電機・精密', industry33: '電気機器' },
  { market: 'JP', side: 'sell', industry17: '小売', industry33: '小売業' },
  { market: 'US', side: 'buy', industry17: 'Technology', industry33: 'Software' },
] as const

assert.deepEqual(
  dashboardIndustryOptions([...rows], 'JP', 'buy', '17'),
  ['素材・化学', '電機・精密'],
  'industry options must only include the active market and candidate side',
)
assert.deepEqual(
  dashboardIndustryOptions([...rows], 'JP', 'sell', '17'),
  ['小売'],
  'switching candidate side must expose only industries with matching rows',
)
assert.deepEqual(
  dashboardIndustryOptions([...rows], 'JP', 'buy', '33'),
  ['化学', '電気機器'],
  'industry level must select the matching taxonomy',
)
assert.deepEqual(
  dashboardIndustryOptions([...rows], 'US', 'buy', '33'),
  ['Software'],
  'market switching must not retain industries from another market',
)
assert.equal(dashboardIndustryValue(rows[0], '17'), '素材・化学')
assert.equal(dashboardIndustryValue(rows[0], '33'), '化学')

console.log('dashboard trade signal industry controls: PASS')

// ── 売買代金のタブ (2026-12-16 オーナーが決めた区切り) ──
{
  assert.equal(parseTurnoverSelection('JP', undefined).id, 'all', 'no parameter starts on すべて')
  assert.equal(parseTurnoverSelection('JP', ['10oku', '1oku']).id, 'all', 'a repeated parameter is not guessed')
  assert.equal(parseTurnoverSelection('US', '10oku').id, 'all', 'JP ids are not US ids')
  assert.deepEqual(
    (({ min, max }) => ({ min, max }))(parseTurnoverSelection('JP', '10oku')),
    { min: 1e9, max: 1e10 },
  )
  const custom = parseTurnoverSelection('US', '5000000-50000000')
  assert.equal(custom.custom, true)
  assert.equal(custom.label, '$5.0M〜$50.0M')
  assert.equal(parseTurnoverSelection('JP', '500000000-').max, null, 'an empty upper bound means no limit')
  assert.equal(parseTurnoverSelection('JP', '5-5').id, 'all', 'the upper bound must exceed the lower bound')
  assert.equal(parseTurnoverSelection('JP', '1e9-').id, 'all', 'only plain integers are read')

  assert.equal(inTurnoverRange(1e9, { min: 1e9, max: 1e10 }), true, 'lower bound is inclusive')
  assert.equal(inTurnoverRange(1e10, { min: 1e9, max: 1e10 }), false, 'upper bound is exclusive')
  assert.equal(inTurnoverRange(null, { min: 0, max: null }), false, 'unknown turnover is never in range')

  // 1 億円未満 2 件と不明 1 件は「すべて」から除かれ、除いた数に入る
  const counts = countTurnoverBands('JP', [5e7, 9.99e7, null, 1e8, 5e8, 2e9, 3e10], parseTurnoverSelection('JP', null))
  assert.deepEqual(counts.bands, { all: 4, '100oku': 1, '10oku': 1, '1oku': 2 })
  assert.equal(counts.total, 7)
  assert.equal(counts.total - counts.selected, 3)

  assert.equal(customTurnoverIdFromInput('JP', '5', '50'), '500000000-5000000000')
  assert.equal(customTurnoverIdFromInput('US', '', ''), '0-')
  assert.equal(customTurnoverIdFromInput('US', '0.5', ''), '500000-')
  assert.equal(customTurnoverIdFromInput('JP', '10', '10'), null)
  assert.equal(customTurnoverIdFromInput('JP', '-1', ''), null)
  assert.equal(customTurnoverIdFromInput('JP', 'abc', ''), null)
  const roundTrip = customTurnoverIdFromInput('JP', '1.5', '')!
  assert.equal(parseTurnoverSelection('JP', roundTrip).min, 1.5e8, 'input and URL agree')
  // URL で読めない大きな値は、黙って「すべて」に戻さず入力の誤りにする (Codex R2)
  assert.equal(customTurnoverIdFromInput('JP', '10000000', ''), null, '16 digits do not fit the URL value')
  assert.equal(customTurnoverIdFromInput('JP', '1e300', ''), null, 'Infinity is not a range')
  assert.equal(customTurnoverIdFromInput('US', '5', '1e300'), null)
  assert.equal(customTurnoverIdFromInput('JP', '9999999', ''), '999999900000000-', '15 digits still fit')

  assert.equal(formatTurnover('JP', 1.23e9), '12.3億')
  assert.equal(formatTurnover('JP', 4.5e10), '450億')
  assert.equal(formatTurnover('JP', 5.5e7), '5,500万')
  assert.equal(formatTurnover('US', 1.4e6), '$1.4M')
  assert.equal(formatTurnover('US', 2.5e9), '$2.5B')
  assert.equal(formatTurnover('US', null), '-')

  const query = fs.readFileSync('lib/queries/dashboard-trade-signals.ts', 'utf8')
  assert.match(query, /'v6',/, 'the payload shape changed, so the cache key moved on')
  assert.match(query, /inTurnoverRange\(row\.avgTurnover, turnover\[market\]\)/, 'candidates are cut by turnover before the top rows are taken')
  assert.match(query, /const memoryOnly = Boolean\(params\.date\)\s+\|\| turnover\.JP\.id !== TURNOVER_DEFAULT_ID/, 'only the default view is written to the DB cache')
  // 上の「売買候補」の件数は、一覧と同じ範囲で数える (取得も React cache で 1 回にまとまる)
  assert.match(fs.readFileSync('components/dashboard/DashboardMarketBrief.tsx', 'utf8'), /loadDashboardTradeSignals\(date, universe, scenarioInterval, 'ALL', jpTurnover, usTurnover\)/)
  assert.match(fs.readFileSync('app/us/page.tsx', 'utf8'), /loadDashboardTradeSignals\(date, null, scenarioInterval, 'US', null, usTurnover\)[\s\S]*loadDashboardTradeSignals\(date, null, scenarioInterval, 'US', null, usTurnover\)/)
  const client = fs.readFileSync('components/dashboard/DashboardTradeSignalTableClient.tsx', 'utf8')
  assert.doesNotMatch(client, /平均出来高下限|minVolume/, 'the share-volume floor was replaced by the turnover tabs')
  assert.match(client, /import \{ TurnoverTabs \} from '@\/components\/ui\/TurnoverTabs'/, 'the dashboard uses the shared turnover tabs')
  assert.doesNotMatch(client, /function TurnoverTabs|TURNOVER_STORAGE_KEY/, 'the tabs are not copied into the dashboard')
  const tabs = fs.readFileSync('components/ui/TurnoverTabs.tsx', 'utf8')
  assert.match(tabs, /const TURNOVER_STORAGE_KEY = 'stockboard\.turnover-custom\.v1'/, 'custom ranges are remembered per market across screens')
  assert.match(tabs, /hrefFor\(band\.id === TURNOVER_DEFAULT_ID \? null : band\.id\)/, 'the default band clears the URL value')
}
console.log('dashboard trade signal turnover tabs: PASS')
