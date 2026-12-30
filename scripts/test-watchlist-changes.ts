// ウォッチリストの「変わった」（lib/watchlist-changes.ts）と読み出し（lib/server/watchlist-changes.ts）の試験。
// 使い捨ての DB（node:sqlite の :memory:）に、読み出しが使う列だけの表を作る。
// 偽物の出どころ：表と列の名前は lib/db/schema.ts（daily_snapshots :736、market_daily_snapshots :329、
// saved_screening_* :1712-1773、trigger_* :1775・:1944-2102、earnings_calendar :2705、market_earnings_calendar :500）と
// lib/queries/us-earnings.ts の market_data_runs の読み方（loadUsEarningsCoverageRun）。
// 状態の言葉は書く側のコードから写した：保存した条件 'completed'・'running'・'error'（lib/server/saved-screening-evaluations.ts:336,397,404）、
// 条件トリガー 'COMPLETED'・'RUNNING'・'FAILED'（lib/server/trigger-evaluations.ts:434-438,490-497,559-561）、
// 決算の batch_runs 'success'・'failed'（scripts/batch-earnings.ts:131,154）。
// 銘柄・日付・6 桁は本物の DB を開かずに作った架空の値。向きは lib/hex-stage.ts の決まり（3→1 は改善、2→3 は悪化）に合わせた。
import assert from 'node:assert/strict'
// @ts-expect-error The pinned Node types predate Node 24's built-in SQLite module.
import { DatabaseSync } from 'node:sqlite'
import { getWatchlistChanges, type WatchlistQueryExecutor } from '@/lib/server/watchlist-changes'
import {
  WATCHLIST_CHANGES_MAX_TICKERS,
  buildWatchlistKindInput,
  calendarDaysBetween,
  classifyStageCodeChange,
  decideWatchlistChangeKinds,
  isWatchlistSurge,
  parseWatchlistArea,
  parseWatchlistTickers,
  sortWatchlistRows,
  stageCodeFromDigits,
  type WatchlistKindInput,
} from '@/lib/watchlist-changes'

const PREV = '2026-12-28'
const LATEST = '2026-12-29'

function pureTests() {
  // 市場と銘柄の読み
  assert.equal(parseWatchlistArea(null), 'jp')
  assert.equal(parseWatchlistArea('us'), 'us')
  assert.equal(parseWatchlistArea('US'), null, '大文字は読まない（URL の値は小文字だけ）')
  assert.equal(parseWatchlistArea('nikkei225'), null)
  const jp = parseWatchlistTickers('7203, 130A,7203.T,abc,,6758', 'JP')
  assert.deepEqual(jp.tickers, ['7203', '130A', '6758'], '重複（7203.T）を除き、登録した順')
  assert.deepEqual(jp.invalid, ['abc'])
  const us = parseWatchlistTickers('F,brk.b,GE,f, ,BAD!', 'US')
  assert.deepEqual(us.tickers, ['F', 'BRK.B', 'GE'], '1 文字・ドット入りの米国株のコードを落とさない')
  assert.deepEqual(us.invalid, ['BAD!'])
  const many = parseWatchlistTickers(Array.from({ length: 101 }, (_, i) => String(1000 + i)).join(','), 'JP')
  assert.equal(many.tickers.length, WATCHLIST_CHANGES_MAX_TICKERS)
  assert.equal(many.requestedCount, 101)
  assert.equal(many.truncated, true, '101 銘柄は先頭の 100 だけ読み、黙って落とさない')

  // 6 桁と向き
  assert.equal(stageCodeFromDigits([1, 2, 3, 4, 5, 6]), '123456')
  assert.equal(stageCodeFromDigits([1, 2, 3, null, 5, 6]), null)
  assert.deepEqual(classifyStageCodeChange('322222', '122222'), { changed: [0], direction: 'improved', enteredOne: true, enteredFour: false })
  assert.deepEqual(classifyStageCodeChange('222222', '332222'), { changed: [0, 1], direction: 'worsened', enteredOne: false, enteredFour: false })
  assert.deepEqual(classifyStageCodeChange('322222', '432222')?.enteredFour, true)
  assert.equal(classifyStageCodeChange('322222', '132222')?.direction, 'mixed', '良くなった桁と悪くなった桁が両方')
  assert.equal(classifyStageCodeChange('132222', '132222')?.direction, 'unchanged')
  assert.equal(classifyStageCodeChange(null, '122222'), null)
  assert.equal(classifyStageCodeChange('12222', '122222'), null)

  // 線
  assert.equal(isWatchlistSurge(5), true)
  assert.equal(isWatchlistSurge(-5), true)
  assert.equal(isWatchlistSurge(4.99), false)
  assert.equal(isWatchlistSurge(4.996), true, '画面と同じく +5.00% と出る値は入る')
  assert.equal(isWatchlistSurge(4.994), false, '+4.99% と出る値は入らない')
  assert.equal(isWatchlistSurge(-4.994), false)
  assert.equal(calendarDaysBetween('2026-12-29', '2027-01-05'), 7)
  assert.equal(calendarDaysBetween('2026-12-29', '2026-12-28'), -1)

  const base: WatchlistKindInput = {
    tradeDate: LATEST,
    stage: { date: LATEST, previousCode: '222222', currentCode: '222222' },
    condition: { available: true, current: true, newHits: 0 },
    earnings: { available: true, nextDate: null },
    price: { changePercent: 1.2, priceDate: LATEST },
  }
  const unchanged = decideWatchlistChangeKinds(base)
  assert.deepEqual(unchanged.kinds, [])
  assert.deepEqual(unchanged.states, { stage: 'unchanged', condition: 'unchanged', surge: 'unchanged', earnings: 'unchanged' })
  const all = decideWatchlistChangeKinds({
    ...base,
    stage: { date: LATEST, previousCode: '322222', currentCode: '132222' },
    condition: { available: true, current: true, newHits: 1 },
    earnings: { available: true, nextDate: '2027-01-05' },
    price: { changePercent: -5, priceDate: LATEST },
  })
  assert.deepEqual(all.kinds, ['stage', 'condition', 'surge', 'earnings'], '混在もステージに入る、7 日後の決算は入る')
  assert.equal(all.stageChange?.direction, 'mixed')
  assert.equal(decideWatchlistChangeKinds({ ...base, earnings: { available: true, nextDate: LATEST } }).states.earnings, 'counted', '0 日は入る')
  assert.equal(decideWatchlistChangeKinds({ ...base, earnings: { available: true, nextDate: '2027-01-06' } }).states.earnings, 'unchanged', '8 日は入らない')
  assert.equal(decideWatchlistChangeKinds({ ...base, earnings: { available: false, nextDate: null } }).states.earnings, 'unavailable', '予定を信じられない時は「予定無し」にしない')
  const late = decideWatchlistChangeKinds({
    ...base,
    stage: { date: PREV, previousCode: '322222', currentCode: '122222' },
    condition: { available: true, current: false, newHits: 0 },
    price: { changePercent: 7, priceDate: PREV },
  })
  assert.deepEqual(late.kinds, [], '値の日が取引日と違えば数えない')
  assert.deepEqual([late.states.stage, late.states.condition, late.states.surge], ['late', 'late', 'late'])
  const noRow = decideWatchlistChangeKinds({ ...base, stage: null, condition: { available: false, current: false, newHits: 0 } })
  assert.equal(noRow.states.stage, 'unavailable', '行が無いのは「変わらない」ではない')
  assert.equal(noRow.states.condition, 'unavailable')
  assert.equal(decideWatchlistChangeKinds({ ...base, price: { changePercent: null, priceDate: LATEST } }).states.surge, 'unavailable')

  // 並び
  const sorted = sortWatchlistRows([
    { ticker: 'A', kinds: [], changePercent: 9 },
    { ticker: 'B', kinds: ['surge'] as const, changePercent: -6 },
    { ticker: 'C', kinds: ['stage', 'earnings'] as const, changePercent: 0.5 },
    { ticker: 'D', kinds: ['surge'] as const, changePercent: 8 },
    { ticker: 'E', kinds: [], changePercent: null },
  ])
  assert.deepEqual(sorted.map((row) => row.ticker), ['C', 'D', 'B', 'A', 'E'], '種類の多い順 → 前日比の絶対値 → 登録した順')
}

function createDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE ohlcv_daily (ticker TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (ticker, date));
    CREATE INDEX ohlcv_date_idx ON ohlcv_daily(date);
    CREATE TABLE daily_snapshots (
      ticker TEXT NOT NULL, date TEXT NOT NULL,
      daily_a_stage INTEGER, daily_b_stage INTEGER, weekly_a_stage INTEGER,
      weekly_b_stage INTEGER, monthly_a_stage INTEGER, monthly_b_stage INTEGER,
      computed_at INTEGER NOT NULL DEFAULT 1798600000, PRIMARY KEY (ticker, date)
    );
    CREATE TABLE market_ohlcv_daily (market TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL, PRIMARY KEY (market, ticker, date));
    CREATE TABLE market_daily_snapshots (
      market TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL,
      daily_a_stage INTEGER, daily_b_stage INTEGER, weekly_a_stage INTEGER,
      weekly_b_stage INTEGER, monthly_a_stage INTEGER, monthly_b_stage INTEGER,
      computed_at INTEGER NOT NULL DEFAULT 1798600000, PRIMARY KEY (market, ticker, date)
    );
    CREATE TABLE saved_screening_definitions (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, definition_version INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE saved_screening_evaluations (
      evaluation_id TEXT PRIMARY KEY, definition_id TEXT NOT NULL, definition_version INTEGER NOT NULL,
      evaluated_at INTEGER NOT NULL DEFAULT 1798600000, as_of TEXT NOT NULL,
      previous_evaluation_id TEXT, previous_as_of TEXT, status TEXT NOT NULL
    );
    CREATE TABLE saved_screening_evaluation_members (
      evaluation_id TEXT NOT NULL, ticker TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY (evaluation_id, ticker)
    );
    CREATE TABLE trigger_definitions (
      id TEXT PRIMARY KEY, market TEXT NOT NULL DEFAULT 'JP', name TEXT NOT NULL,
      evaluation_version INTEGER NOT NULL DEFAULT 1, archived_at INTEGER
    );
    CREATE TABLE trigger_evaluations (
      id TEXT PRIMARY KEY, definition_id TEXT NOT NULL, market TEXT NOT NULL DEFAULT 'JP',
      evaluation_version INTEGER NOT NULL, resolved_as_of TEXT NOT NULL, completed_at INTEGER,
      status TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 1798600000
    );
    CREATE TABLE trigger_evaluation_members (evaluation_id TEXT NOT NULL, ticker TEXT NOT NULL, PRIMARY KEY (evaluation_id, ticker));
    CREATE TABLE trigger_lifecycle_events (
      id TEXT PRIMARY KEY, current_evaluation_id TEXT NOT NULL, ticker TEXT NOT NULL, event_type TEXT NOT NULL
    );
    CREATE TABLE earnings_calendar (ticker TEXT NOT NULL, announce_date TEXT NOT NULL, PRIMARY KEY (ticker, announce_date));
    CREATE TABLE batch_runs (id INTEGER PRIMARY KEY, job_type TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL);
    CREATE TABLE market_earnings_calendar (
      market TEXT NOT NULL, ticker TEXT NOT NULL, report_date TEXT NOT NULL, time_bucket TEXT, source TEXT NOT NULL,
      PRIMARY KEY (market, ticker, report_date)
    );
    CREATE TABLE market_data_runs (
      id INTEGER PRIMARY KEY, market TEXT NOT NULL, job_type TEXT NOT NULL, status TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}', finished_at INTEGER
    );
  `)
  const executor: WatchlistQueryExecutor = {
    async all<T>(sql: string, args: readonly unknown[] = []) { return db.prepare(sql).all(...args) as T[] },
    async get<T>(sql: string, args: readonly unknown[] = []) { return db.prepare(sql).get(...args) as T | undefined },
  }
  const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args)
  const jpStage = (ticker: string, date: string, code: string) =>
    run('INSERT INTO daily_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1798700000)', ticker, date, ...[...code].map(Number))
  const usStage = (ticker: string, date: string, code: string) =>
    run("INSERT INTO market_daily_snapshots VALUES ('US', ?, ?, ?, ?, ?, ?, ?, ?, 1798700000)", ticker, date, ...[...code].map(Number))
  return { executor, run, jpStage, usStage }
}

async function jpTests() {
  const { executor, run, jpStage } = createDb()
  for (const ticker of ['7203', '6758', '9984', '130A']) run('INSERT INTO ohlcv_daily VALUES (?, ?)', ticker, LATEST)
  jpStage('7203', PREV, '322222'); jpStage('7203', LATEST, '122222') // 改善（1 に入った）
  jpStage('6758', PREV, '222222'); jpStage('6758', LATEST, '222222') // 変わらない
  jpStage('130A', LATEST, '444444') // 前の日の行が無い（新しく上場）
  // 9984 は 6 ステージの行が無い
  jpStage('1301', PREV, '111111'); jpStage('1301', LATEST, '111111') // 監視していない銘柄は返さない

  // 保存した条件：今日の分で済んだもの（7203 が NEW、6758 が STAY）、直した後の初回（全部 STAY）、止めた条件
  run('INSERT INTO saved_screening_definitions VALUES (?, ?, 2, 1)', 'saved-a', '押し目')
  run("INSERT INTO saved_screening_evaluations VALUES ('saved-a:v2:old', 'saved-a', 2, 1798500000, ?, NULL, NULL, 'completed')", PREV)
  run("INSERT INTO saved_screening_evaluations VALUES ('saved-a:v1:new', 'saved-a', 1, 1798700000, ?, NULL, NULL, 'completed')", LATEST)
  run("INSERT INTO saved_screening_evaluations VALUES ('saved-a:v2:now', 'saved-a', 2, 1798700000, ?, 'saved-a:v2:old', ?, 'completed')", LATEST, PREV)
  run("INSERT INTO saved_screening_evaluation_members VALUES ('saved-a:v2:now', '7203', 'NEW'), ('saved-a:v2:now', '6758', 'STAY'), ('saved-a:v2:now', '9984', 'OUT')")
  run("INSERT INTO saved_screening_evaluation_members VALUES ('saved-a:v1:new', '6758', 'NEW')") // 古い版の当てはめは読まない
  run('INSERT INTO saved_screening_definitions VALUES (?, ?, 1, 1)', 'saved-b', '直した条件')
  run("INSERT INTO saved_screening_evaluations VALUES ('saved-b:v1:now', 'saved-b', 1, 1798700000, ?, NULL, NULL, 'completed')", LATEST)
  run("INSERT INTO saved_screening_evaluation_members VALUES ('saved-b:v1:now', '7203', 'STAY')")
  run('INSERT INTO saved_screening_definitions VALUES (?, ?, 1, 0)', 'saved-off', '止めた条件')
  run("INSERT INTO saved_screening_evaluations VALUES ('saved-off:v1', 'saved-off', 1, 1798700000, ?, NULL, NULL, 'completed')", LATEST)
  run("INSERT INTO saved_screening_evaluation_members VALUES ('saved-off:v1', '6758', 'NEW')")
  // 条件トリガー：RE_ENTRY は「新しく」、ほかの members は「続けて」。アーカイブ・米国株は読まない
  run("INSERT INTO trigger_definitions VALUES ('trig-a', 'JP', '25日線の押し', 3, NULL)")
  run("INSERT INTO trigger_evaluations VALUES ('trig-a-1', 'trig-a', 'JP', 3, ?, 1798500000, 'COMPLETED', 1798500000)", PREV)
  run("INSERT INTO trigger_evaluations VALUES ('trig-a-2', 'trig-a', 'JP', 3, ?, 1798700000, 'COMPLETED', 1798700000)", LATEST)
  run("INSERT INTO trigger_evaluation_members VALUES ('trig-a-2', '6758'), ('trig-a-2', '130A'), ('trig-a-1', '7203')")
  run("INSERT INTO trigger_lifecycle_events VALUES ('ev1', 'trig-a-2', '6758', 'RE_ENTRY'), ('ev2', 'trig-a-1', '7203', 'NEW')")
  run("INSERT INTO trigger_definitions VALUES ('trig-old', 'JP', 'しまった条件', 1, 1798000000)")
  run("INSERT INTO trigger_evaluations VALUES ('trig-old-1', 'trig-old', 'JP', 1, ?, 1798700000, 'COMPLETED', 1798700000)", LATEST)
  run("INSERT INTO trigger_evaluation_members VALUES ('trig-old-1', '7203')")
  run("INSERT INTO trigger_definitions VALUES ('trig-us', 'US', 'US の条件', 1, NULL)")
  // 決算
  run("INSERT INTO earnings_calendar VALUES ('7203', '2026-12-20'), ('7203', '2027-01-05'), ('7203', '2027-02-05'), ('6758', '2027-01-06'), ('130A', '')")
  // 1798545600 = 2026-12-29 21:00 JST（済んだ回）。その後に失敗した回がある
  run("INSERT INTO batch_runs VALUES (1, 'earnings_calendar', 1798545000, 1798545600, 'success'), (2, 'earnings_calendar', 1798600000, 1798600100, 'failed')")

  const result = await getWatchlistChanges({ market: 'JP', tickers: ['7203', '6758', '9984', '130A'] }, executor)
  assert.equal(result.tradeDate, LATEST)
  assert.equal(result.stageDate, LATEST)
  assert.equal(result.previousStageDate, PREV)
  assert.equal(result.sources.stage.finishedAt, 1798700000)
  assert.equal(result.sources.ml.reason, 'no_table')
  assert.deepEqual(result.tickers.map((row) => row.ticker), ['7203', '6758', '9984', '130A'], '登録した順のまま、監視していない銘柄は返さない')
  const byTicker = new Map(result.tickers.map((row) => [row.ticker, row]))
  assert.deepEqual(byTicker.get('7203')?.stage, { date: LATEST, currentCode: '122222', previousDate: PREV, previousCode: '322222' })
  assert.equal(byTicker.get('9984')?.stage, null, '行が無い銘柄は null')
  assert.deepEqual(byTicker.get('130A')?.stage, { date: LATEST, currentCode: '444444', previousDate: null, previousCode: null })

  assert.deepEqual(
    result.conditionDefinitions.map((definition) => [definition.kind, definition.id, definition.asOf, definition.status, definition.baseline]),
    [
      ['saved_screening', 'saved-a', LATEST, 'ok', false],
      ['saved_screening', 'saved-b', LATEST, 'ok', true],
      ['trigger', 'trig-a', LATEST, 'ok', false],
    ],
    '止めた条件・アーカイブした条件・米国株の条件は読まない。直した後の初回は baseline',
  )
  assert.equal(result.conditionsCurrent, true)
  const hits = (ticker: string) => (byTicker.get(ticker)?.conditions ?? []).map((hit) => `${hit.id}:${hit.membership}`).sort()
  assert.deepEqual(hits('7203'), ['saved-a:new', 'saved-b:stay'], '前の日の条件トリガーの NEW と、しまった条件は出ない')
  assert.deepEqual(hits('6758'), ['saved-a:stay', 'trig-a:new'], 'RE_ENTRY は新しく、古い版の当てはめは読まない')
  assert.deepEqual(hits('9984'), [], 'OUT は出さない')
  assert.deepEqual(hits('130A'), ['trig-a:stay'])

  assert.deepEqual(byTicker.get('7203')?.nextEarnings, { date: '2027-01-05', timeBucket: null }, '取引日以降の最初の予定')
  assert.equal(byTicker.get('130A')?.nextEarnings, null, '空の日付は予定にしない')
  assert.deepEqual(
    [result.sources.earnings.status, result.sources.earnings.valueDate, result.sources.earnings.finishedAt],
    ['failed', LATEST, 1798545600],
    '状態は最新の回、日付と時刻は最後に済んだ回（日本の日付）',
  )

  const decide = (ticker: string, changePercent: number) => decideWatchlistChangeKinds(
    buildWatchlistKindInput(result, byTicker.get(ticker)!, { changePercent, priceDate: LATEST }),
  )
  assert.deepEqual(decide('7203', 2).kinds, ['stage', 'condition', 'earnings'])
  assert.deepEqual(decide('6758', -5).kinds, ['condition', 'surge'], '6758 の決算は 8 日後で入らない')
  assert.deepEqual(decide('9984', 0).states.stage, 'unavailable')
  assert.deepEqual(decide('130A', 0).kinds, [], '前の日の行が無い銘柄は変化に数えない')

  // 6 ステージが前の日のまま（株価だけ今日）：ステージは遅れ、急変は数える
  run('INSERT INTO ohlcv_daily VALUES (?, ?)', '7203', '2026-12-30')
  const lagging = await getWatchlistChanges({ market: 'JP', tickers: ['7203'] }, executor)
  assert.equal(lagging.tradeDate, '2026-12-30')
  assert.equal(lagging.sources.stage.reason, 'not_current')
  assert.equal(lagging.conditionsCurrent, false)
  assert.equal(lagging.sources.conditions.reason, 'not_current')
  const lagDecision = decideWatchlistChangeKinds(buildWatchlistKindInput(lagging, lagging.tickers[0], { changePercent: 6, priceDate: '2026-12-30' }))
  assert.deepEqual(lagDecision.kinds, ['surge', 'earnings'], '決算は 12/30 から 6 日後で入る')
  assert.equal(lagDecision.states.stage, 'late')
  assert.equal(lagDecision.states.condition, 'late', '前の日の当てはめの NEW は数えない')

  // 失敗した当てはめ・条件が 1 つも無い
  run("INSERT INTO trigger_evaluations VALUES ('trig-a-3', 'trig-a', 'JP', 3, '2026-12-30', NULL, 'FAILED', 1798800000)")
  run("INSERT INTO saved_screening_evaluations VALUES ('saved-a:v2:next', 'saved-a', 2, 1798800000, '2026-12-30', 'saved-a:v2:now', ?, 'running')", LATEST)
  const failed = await getWatchlistChanges({ market: 'JP', tickers: ['7203', '6758'] }, executor)
  assert.equal(failed.sources.conditions.status, 'failed')
  const failedDefinitions = new Map(failed.conditionDefinitions.map((definition) => [definition.id, definition]))
  assert.deepEqual([failedDefinitions.get('trig-a')?.asOf, failedDefinitions.get('trig-a')?.status], [LATEST, 'failed'], '失敗した回の日ではなく、前の済んだ回の日')
  assert.deepEqual([failedDefinitions.get('saved-a')?.asOf, failedDefinitions.get('saved-a')?.status], [LATEST, 'running'], '途中の回の日ではなく、前の済んだ回の日')
  assert.equal(failed.sources.conditions.valueDate, LATEST)
  assert.equal(failed.conditionsCurrent, false)
  assert.deepEqual(
    (failed.tickers.find((row) => row.ticker === '6758')?.conditions ?? []).map((hit) => `${hit.id}:${hit.membership}:${hit.asOf}`).sort(),
    [`saved-a:stay:${LATEST}`, `trig-a:new:${LATEST}`],
    '当てはまった銘柄も前の済んだ回から読む',
  )
  assert.deepEqual((await getWatchlistChanges({ market: 'JP', tickers: [] }, executor)).tickers, [])

  // 取引日の済んだ回の後に、同じ日をやり直す回が途中・失敗：日付は取引日なので conditionsCurrent は true、NEW も数える（状態は定義ごとにだけ出る）
  const redo = createDb()
  redo.run('INSERT INTO ohlcv_daily VALUES (?, ?)', '7203', LATEST)
  redo.run('INSERT INTO saved_screening_definitions VALUES (?, ?, 1, 1)', 'saved-c', 'やり直し中')
  redo.run("INSERT INTO saved_screening_evaluations VALUES ('c:done', 'saved-c', 1, 1798700000, ?, 'c:prev', ?, 'completed')", LATEST, PREV)
  redo.run("INSERT INTO saved_screening_evaluations VALUES ('c:redo', 'saved-c', 1, 1798800000, ?, 'c:done', ?, 'running')", LATEST, LATEST)
  redo.run("INSERT INTO saved_screening_evaluation_members VALUES ('c:done', '7203', 'NEW')")
  redo.run("INSERT INTO trigger_definitions VALUES ('trig-c', 'JP', 'やり直して失敗', 1, NULL)")
  redo.run("INSERT INTO trigger_evaluations VALUES ('tc-1', 'trig-c', 'JP', 1, ?, 1798700000, 'COMPLETED', 1798700000)", LATEST)
  redo.run("INSERT INTO trigger_evaluations VALUES ('tc-2', 'trig-c', 'JP', 1, ?, NULL, 'FAILED', 1798800000)", LATEST)
  redo.run("INSERT INTO trigger_evaluation_members VALUES ('tc-1', '7203')")
  const redone = await getWatchlistChanges({ market: 'JP', tickers: ['7203'] }, redo.executor)
  assert.deepEqual(
    redone.conditionDefinitions.map((definition) => [definition.id, definition.asOf, definition.status]),
    [['saved-c', LATEST, 'running'], ['trig-c', LATEST, 'failed']],
  )
  assert.equal(redone.conditionsCurrent, true, '状態が途中・失敗でも、日付が取引日なら current')
  assert.equal(redone.sources.conditions.status, 'failed')
  assert.equal(redone.sources.conditions.reason, null)
  const redoDecision = decideWatchlistChangeKinds(buildWatchlistKindInput(redone, redone.tickers[0], { changePercent: 0, priceDate: LATEST }))
  assert.equal(redoDecision.states.condition, 'counted', '取引日の済んだ回の NEW を数える')

  // 株価が 1 件も無い（取引日が無い）：条件がまだ済んでいなくても current にしない
  const noPrice = createDb()
  noPrice.run('INSERT INTO saved_screening_definitions VALUES (?, ?, 1, 1)', 'saved-d', 'まだ')
  const noPriceResult = await getWatchlistChanges({ market: 'JP', tickers: ['7203'] }, noPrice.executor)
  assert.equal(noPriceResult.tradeDate, null)
  assert.equal(noPriceResult.conditionsCurrent, false)
  const empty = createDb()
  const none = await getWatchlistChanges({ market: 'JP', tickers: ['7203'] }, empty.executor)
  assert.equal(none.tradeDate, null)
  assert.equal(none.sources.conditions.reason, 'no_definitions')
  assert.equal(none.sources.earnings.status, 'not_run')
  assert.equal(none.tickers[0].stage, null)
}

async function usTests() {
  const { executor, run, usStage } = createDb()
  for (const ticker of ['AAPL', 'F', 'BRK.B']) run("INSERT INTO market_ohlcv_daily VALUES ('US', ?, ?)", ticker, LATEST)
  run("INSERT INTO ohlcv_daily VALUES ('7203', '2026-12-30')") // 日本株の日付は米国株の取引日に使わない
  usStage('AAPL', PREV, '222222'); usStage('AAPL', LATEST, '322222') // 悪化
  usStage('F', PREV, '111111'); usStage('F', LATEST, '111111')
  run("INSERT INTO trigger_definitions VALUES ('trig-us', 'US', 'US の条件', 1, NULL)")
  run("INSERT INTO market_earnings_calendar VALUES ('US', 'AAPL', '2027-01-02', 'after_close', 'finnhub'), ('US', 'AAPL', '2027-04-02', NULL, 'finnhub'), ('US', 'F', '2027-01-03', NULL, 'other')")
  const now = Math.floor(Date.now() / 1000)
  run("INSERT INTO market_data_runs VALUES (1, 'US', 'finnhub_earnings', 'success', ?, ?)", JSON.stringify({ from: '2026-12-01', to: '2027-03-31' }), now - 3600)

  const result = await getWatchlistChanges({ market: 'US', tickers: ['AAPL', 'F', 'BRK.B'] }, executor)
  assert.equal(result.tradeDate, LATEST)
  assert.equal(result.sources.conditions.reason, 'us_conditions_not_evaluated_daily', '米国株の条件は毎日当てはめていない')
  assert.deepEqual(result.conditionDefinitions, [])
  const byTicker = new Map(result.tickers.map((row) => [row.ticker, row]))
  assert.equal(byTicker.get('AAPL')?.stage?.currentCode, '322222')
  assert.equal(byTicker.get('BRK.B')?.stage, null)
  assert.deepEqual(byTicker.get('AAPL')?.nextEarnings, { date: '2027-01-02', timeBucket: 'after_close' })
  assert.match(result.sources.earnings.valueDate ?? '', /^\d{4}-\d{2}-\d{2}$/, '米国株の決算の予定は米国の日付')
  assert.equal(byTicker.get('F')?.nextEarnings, null, 'finnhub でない行は読まない')
  const aapl = decideWatchlistChangeKinds(buildWatchlistKindInput(result, byTicker.get('AAPL')!, { changePercent: 0.4, priceDate: LATEST }))
  assert.deepEqual(aapl.kinds, ['stage', 'earnings'])
  assert.equal(aapl.states.condition, 'unavailable')
  assert.equal(aapl.stageChange?.direction, 'worsened')

  // 取り込みが古い・範囲が足りない時は「予定無し」にしない
  run("INSERT INTO market_data_runs VALUES (2, 'US', 'finnhub_earnings', 'success', ?, ?)", JSON.stringify({ from: '2026-12-01', to: '2027-03-31' }), now - 30 * 86_400)
  const stale = await getWatchlistChanges({ market: 'US', tickers: ['AAPL'] }, executor)
  assert.equal(stale.sources.earnings.status, 'unavailable')
  assert.equal(stale.sources.earnings.reason, 'stale')
  assert.equal(stale.tickers[0].nextEarnings, null)
  const nyDate = (seconds: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(seconds * 1000))
  assert.equal(stale.sources.earnings.valueDate, nyDate(now - 30 * 86_400), '予定を出さない時も、最後に済んだ回の日（米国の日付）は返す')
  assert.equal(decideWatchlistChangeKinds(buildWatchlistKindInput(stale, stale.tickers[0], { changePercent: 0, priceDate: LATEST })).states.earnings, 'unavailable')
  run("INSERT INTO market_data_runs VALUES (3, 'US', 'finnhub_earnings', 'success', ?, ?)", JSON.stringify({ from: '2026-12-01', to: '2027-01-02' }), now)
  assert.equal((await getWatchlistChanges({ market: 'US', tickers: ['AAPL'] }, executor)).sources.earnings.reason, 'range_uncovered')
}

async function main() {
  pureTests()
  await jpTests()
  await usTests()
  console.log('watchlist changes tests passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
