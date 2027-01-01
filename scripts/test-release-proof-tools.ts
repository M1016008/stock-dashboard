import assert from 'node:assert/strict'
import fs, { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseBundleArguments } from './create-release-runtime-bundle'
import { JP_FRESHNESS_KEYS, US_FRESHNESS_KEYS, US_PARTIAL_MIN_COVERAGE_PCT, assertOutputDirectory, checkFreshness, checkHealth, checkHistory, parseArguments, parseUsCompletion, writerProcesses } from './create-sma-release-preflight-proof'
import { REHEARSAL_PARENT, REHEARSAL_PORTS, assertRehearsalRoot, buildKnowsIsolation, rehearsalHealthAccepted } from './rehearse-web-analog-release'

const sha = (c: string) => c.repeat(40)

// 束を作る引数
assert.deepEqual(parseBundleArguments([`--commit=${sha('a')}`, `--baseline=${sha('b')}`, '--out=/tmp/x']), { commit: sha('a'), baseline: sha('b'), out: '/tmp/x' })
assert.throws(() => parseBundleArguments([`--commit=${sha('a')}`, '--baseline=034310b', '--out=/tmp/x']), /baseline/)
assert.throws(() => parseBundleArguments([`--commit=${sha('a')}`, `--baseline=${sha('b')}`, '--out=relative']), /out/)

// 証明: 代表の銘柄の履歴
const row = (date: string) => ({ date, open: 10, high: 11, low: 9, close: 10.5, volume: 100 })
const history = { ticker: '1306', period: 'all', count: 2, rows: [row('2026-11-26'), row('2026-11-27')] }
checkHistory(history, '1306', '2026-11-27')
assert.throws(() => checkHistory(history, '1306', '2026-11-28'), /history_date_or_count/)
assert.throws(() => checkHistory({ ...history, rows: [row('2026-11-27'), row('2026-11-26')] }, '1306', '2026-11-26'), /history_order/)
assert.throws(() => checkHistory({ ...history, count: 2, rows: [row('2026-11-26'), { ...row('2026-11-27'), low: 12 }] }, '1306', '2026-11-27'), /history_ohlc/)

// 証明: 健康の確認
checkHealth({ status: 'ok', overall: 'healthy', storageStatus: 'available' }, 'web')
assert.throws(() => checkHealth({ status: 'degraded', overall: 'degraded', storageStatus: 'verifying' }, 'web'), /health:web/)

// 証明: 鮮度 (米国の取り込みが partial なら止まる)
const dates = (day: string) => Object.fromEntries([...new Set([...JP_FRESHNESS_KEYS, ...US_FRESHNESS_KEYS])].map((key) => [key, day]))
const basis = 'tiingo_adj_ohlc_ratio_v1'
const freshness = {
  checkedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  expected: { jp: '2026-11-27', us: '2026-11-27' }, dates: { jp: dates('2026-11-27'), us: dates('2026-11-27') },
  usAutomation: { priceBasis: basis, derivedPriceBasis: basis, analogPriceBasis: basis, priceBasisCurrent: true, ingestionStatus: 'complete', ingestionNeedsRetry: false },
  actions: [{ key: 'jp-core', state: 'fresh' }, { key: 'us', state: 'fresh' }], activeLocks: ['trigger_historical_worker'],
}
assert.deepEqual(checkFreshness(freshness).usIngestion.status, 'PASS')
assert.equal(checkFreshness(freshness).us, '2026-11-27')
assert.throws(() => checkFreshness({ ...freshness, checkedAt: new Date(Date.now() - 61 * 60_000).toISOString() }), /freshness_report_stale/)
assert.throws(() => checkFreshness({ ...freshness, checkedAt: 'x' }), /freshness_report_stale/)
// 米国株の partial: 足りないのが「その日の行が無い」銘柄だけ、最新日が予定どおり、カバー率 95% 以上、派生のデータが最新なら、記録を残して通す。
const completionLine = (fields: string) => `US OHLCV complete: status=partial, succeeded=11467, failed=0, pendingEmpty=0, ${fields}, providerNotFound=0, temporaryNotFound=0, newlyPermanent=0, revertedFromPermanent=0, promotionGuardTriggered=false, deferred=0, rows=11591, latest=2026-11-27`
const completion = parseUsCompletion(`x\nUS OHLCV complete: status=partial, succeeded=0, pendingTargetMissing=11570, latest=2026-11-26\n${completionLine('pendingTargetMissing=83')}\n`)!
assert.deepEqual(completion, { status: 'partial', failed: 0, pendingEmpty: 0, pendingTargetMissing: 83, temporaryNotFound: 0, deferred: 0, promotionGuardTriggered: 'false', latest: '2026-11-27' })
const partial = { ...freshness, usAutomation: { ...freshness.usAutomation, ingestionStatus: 'partial', ingestionNeedsRetry: true, coveragePct: 99.28 },
  usCoverageHealth: { pmsStatus: 'ok', featureStatus: 'ok', pmsDate: '2026-11-27', featureDate: '2026-11-27' },
  actions: [{ key: 'jp-core', state: 'fresh' }, { key: 'us', state: 'would_trigger', reason: 'expected=2026-11-27, stale=-, ingestion=partial' }] }
assert.deepEqual(checkFreshness(partial, new Date(), completion).usIngestion,
  { status: 'PASS_WITH_RECORDED_PARTIAL_COVERAGE', ingestionStatus: 'partial', coveragePct: 99.28, pendingTargetMissing: 83, completionLatest: '2026-11-27',
    pendingEmpty: 0, emptyEndedTickers: [], emptyEvidenceRunId: null })
assert.equal(US_PARTIAL_MIN_COVERAGE_PCT, 95)
// 境目 (2027-01-01 オーナー決定で 95%): 95.00 は通り、94.99 は止まる。98% の線の時に止まった 97.38 (2026-12-31 の分) と 97.99 は通る。
for (const coveragePct of [95, 95.0, 95.01, 97.38, 97.99, 98, 100]) assert.equal(checkFreshness({ ...partial, usAutomation: { ...partial.usAutomation, coveragePct } }, new Date(), completion).usIngestion.coveragePct, coveragePct, String(coveragePct))
for (const coveragePct of [94.99, 94.9, 90, 0, -1, null, undefined, NaN, '', 'x']) assert.throws(() => checkFreshness({ ...partial, usAutomation: { ...partial.usAutomation, coveragePct } }, new Date(), completion), /us_partial_coverage_below_95/, String(coveragePct))
assert.throws(() => checkFreshness(partial, new Date(), { ...completion, failed: 1 }), /not_only_target_missing/)
assert.throws(() => checkFreshness(partial, new Date(), { ...completion, deferred: 2 }), /not_only_target_missing/)
assert.throws(() => checkFreshness(partial, new Date(), { ...completion, latest: '2026-11-26' }), /not_only_target_missing/)
assert.throws(() => checkFreshness(partial, new Date(), null), /not_only_target_missing/)
assert.throws(() => checkFreshness(partial, new Date(), { ...completion, promotionGuardTriggered: null }), /not_only_target_missing/)
// 最後の行が 06:30 の止まった回 (最新日が古い) や古い形の行なら止まる。
const stopped = parseUsCompletion(`${completionLine('pendingTargetMissing=83')}\nUS OHLCV complete: status=partial, succeeded=0, failed=0, pendingEmpty=0, pendingTargetMissing=11570, temporaryNotFound=0, promotionGuardTriggered=false, deferred=0, rows=295, latest=2026-11-26\n`)
assert.throws(() => checkFreshness(partial, new Date(), stopped), /not_only_target_missing/)
assert.throws(() => checkFreshness(partial, new Date(), parseUsCompletion('US OHLCV complete: succeeded=447, failed=0, unavailable=0, deferred=0, rows=0, latest=2026-11-27\n')), /not_only_target_missing/)
assert.throws(() => checkFreshness({ ...partial, dates: { ...partial.dates, us: { ...partial.dates.us, mlSimilar: '2026-11-26' } } }, new Date(), completion), /us_freshness:mlSimilar/)
import { US_EMPTY_ENDED_MAX, US_EMPTY_EVIDENCE_SQL, US_EMPTY_MAX_MISSING_TRADING_DAYS, US_LATEST_OHLCV_RUN_SQL, acceptEndedEmpties, parseUsRunLog, readUsEmptyEvidence, usTradingDaysAfter } from './create-sma-release-preflight-proof'
// @ts-expect-error The pinned Node types predate Node 24's built-in SQLite module.
import { DatabaseSync } from 'node:sqlite'
// 空で返った銘柄 (pendingEmpty) の例外 (11/19 の IBO): 全件の回で、DB の回の記録がログと同じで、その回に空と記録された銘柄が
// Tiingo の end_date < 対象の日 のものだけ、数が一致するときだけ通す。1 取引日足りない銘柄は 3 件まで、0 取引日の銘柄は数えない (12/30 オーナー決定)。
{
  // 合成の銘柄は、どれも「最終日の 1 日分だけ足りない」形 (12/29 の直しの前は IBO の最後の値が 11-20 だった。足りない 4 取引日は今は止まる、下の試験)。
  const ibo = { ticker: 'IBO', status: 'PENDING', statusReason: 'EMPTY_RESPONSE', lastObservedTargetDate: '2026-11-27', lastSuccessDataDate: '2026-11-25', endDate: '2026-11-26', heldLastDate: '2026-11-25' }
  const runLog = { targets: 11571, activeInvestable: 11571, slaTargetDate: '2026-11-27', succeeded: 11467, rows: 11591 }
  // payload の historyFrom・targetEndDate・forceFullRefresh は、12/29 の本物の回 1635 の payload の形 (日次の回は対象の日・false) を当てた。
  const payload = (over: Record<string, unknown> = {}) => JSON.stringify({ historyFrom: '2026-11-27', targetEndDate: '2026-11-27', forceFullRefresh: false,
    limit: null, tickers: null, slaTargetDate: '2026-11-27', pendingEmpty: 1, pendingTargetMissing: 83, temporaryNotFound: 0, deferred: 0, promotionGuardTriggered: false, ...over })
  const run = { id: 1532, status: 'partial', startedAt: 100, finishedAt: 200, totalTickers: 11571, succeeded: 11467, failed: 0, rowsInserted: 11591, payloadJson: payload() }
  const ev = (rows: any[], over: Record<string, unknown> = {}) => ({ run: { ...run, payloadJson: payload({ pendingEmpty: rows.length }), ...over }, rows })
  const withEmpty = (n: number) => ({ ...completion, pendingEmpty: n })
  const second = { ...ibo, ticker: 'ZZZ', endDate: '2026-11-25', lastSuccessDataDate: '2026-11-24', heldLastDate: '2026-11-24' }
  const ok = (c: any, source: any, log: any = runLog) => checkFreshness(partial, new Date(), c, source, log).usIngestion
  const stop = (c: any, source: any, log: any = runLog) => assert.throws(() => checkFreshness(partial, new Date(), c, source, log), /not_only_target_missing/)
  assert.deepEqual(ok(withEmpty(1), ev([ibo])),
    { status: 'PASS_WITH_RECORDED_PARTIAL_COVERAGE', ingestionStatus: 'partial', coveragePct: 99.28, pendingTargetMissing: 83, completionLatest: '2026-11-27',
      pendingEmpty: 1, emptyEndedTickers: [{ ticker: 'IBO', endDate: '2026-11-26', lastSuccessDataDate: '2026-11-25', heldLastDate: '2026-11-25', missingTradingDays: 0 }], emptyEvidenceRunId: 1532 })
  assert.deepEqual(ok(withEmpty(2), ev([second, ibo])).emptyEndedTickers?.map((row) => row.ticker), ['IBO', 'ZZZ'])
  const third = { ...ibo, ticker: 'YYY', endDate: '2026-11-24', lastSuccessDataDate: '2026-11-23', heldLastDate: '2026-11-23' }
  assert.deepEqual(ok(withEmpty(3), ev([second, third, ibo])).emptyEndedTickers?.map((row) => row.ticker), ['IBO', 'YYY', 'ZZZ'])
  for (const endDate of ['2026-11-27', '2026-11-28', null]) stop(withEmpty(3), ev([ibo, second, { ...third, endDate }]))
  // 止まるもの (銘柄の記録): 記録を渡していない・無い・数が合わない、3 件以上、end_date が対象の日以降・無い・形が違う、別の日、空でない状態、重複。
  stop(withEmpty(1), null); stop(withEmpty(1), ev([])); stop(withEmpty(1), { ...ev([ibo, second]), run: ev([ibo]).run }); stop(withEmpty(2), { ...ev([ibo]), run: ev([ibo, second]).run })
  // 1 取引日足りない銘柄 (ZZZ の形) は数の上限 (US_EMPTY_ENDED_MAX) ちょうどは通り、1 つ多いと止まる (どの銘柄も 1 件ずつの照らし合わせは通る形)。
  // 0 取引日の銘柄 (IBO の形、end_date が休場日) は上限に数えないので、多くても通る。
  const many = (n: number, base: any = second) => Array.from({ length: n }, (_, i) => ({ ...base, ticker: `T${String(i).padStart(3, '0')}` }))
  assert.equal(ok(withEmpty(US_EMPTY_ENDED_MAX), ev(many(US_EMPTY_ENDED_MAX))).emptyEndedTickers?.length, US_EMPTY_ENDED_MAX)
  stop(withEmpty(US_EMPTY_ENDED_MAX + 1), ev(many(US_EMPTY_ENDED_MAX + 1)))
  assert.equal(ok(withEmpty(US_EMPTY_ENDED_MAX + 6), ev(many(US_EMPTY_ENDED_MAX + 6, ibo))).emptyEndedTickers?.length, US_EMPTY_ENDED_MAX + 6)
  assert.deepEqual(ok(withEmpty(3), ev([ibo, second, third])).emptyEndedTickers?.map((t) => t.missingTradingDays), [0, 1, 1])
  // 2 取引日以上足りない銘柄 (取り込みの漏れのおそれ) が 1 件でも混ざると止まる: 足りない取引日が上限を超える・最後の日が無い・形が違う・最終日より後。
  for (const heldLastDate of ['2026-11-19', '2026-11-11', null, '2026/11/23', '2026-11-25'])
    stop(withEmpty(3), ev([ibo, second, { ...third, heldLastDate }]))
  // 見るのは持っている値 (heldLastDate)。記録の last_success_data_date が最終日の前の日でも、持っている値が足りなければ止まる。
  stop(withEmpty(1), ev([{ ...ibo, heldLastDate: '2026-11-20' }]))
  assert.equal(acceptEndedEmpties(3, '2026-11-27', ev([ibo, second, third]), runLog, withEmpty(3))?.tickers.length, 3)
  // 足りない取引日の線を 0 にすると (持っている値が最終日まであることを求める)、1 取引日足りない銘柄も止まる。最終日まである形なら通る。
  // (IBO の end_date 11-26 は感謝祭の休場日なので、11-25 まで持っていれば足りない取引日は 0。ZZZ は end 11-25・持っている値 11-24 で 1 取引日足りない。)
  assert.equal(acceptEndedEmpties(1, '2026-11-27', ev([second]), runLog, withEmpty(1), 0), null)
  assert.equal(acceptEndedEmpties(1, '2026-11-27', ev([second]), runLog, withEmpty(1))?.tickers[0].ticker, 'ZZZ')
  assert.equal(acceptEndedEmpties(1, '2026-11-27', ev([ibo]), runLog, withEmpty(1), 0)?.tickers[0].ticker, 'IBO')
  // 持っている最後の日が end_date と同じなら、頼む期間が無く空にならない (取り込みの道筋に合わない) ので止まる。
  stop(withEmpty(1), ev([{ ...second, heldLastDate: '2026-11-25' }])); stop(withEmpty(1), ev([{ ...ibo, heldLastDate: '2026-11-26' }]))
  assert.equal(US_EMPTY_MAX_MISSING_TRADING_DAYS, 1)
  // 記録と数が合わない: ログの空の数・DB の回の空の数・空と記録された銘柄の数のどれかが違うと止まる。
  stop(withEmpty(3), { ...ev([ibo, second]), run: ev([ibo, second, third]).run }); stop(withEmpty(2), ev([ibo, second, third]))
  stop(withEmpty(3), ev([ibo, second, third], { payloadJson: payload({ pendingEmpty: 2 }) }))
  // 取引日の数え方 (週末と米国の休場日は数えない。lib/server/us-data-freshness.ts の暦)。
  assert.equal(usTradingDaysAfter('2026-12-16', '2026-12-17'), 1); assert.equal(usTradingDaysAfter('2026-12-17', '2026-12-17'), 0)
  assert.equal(usTradingDaysAfter('2026-12-18', '2026-12-21'), 1, 'weekend'); assert.equal(usTradingDaysAfter('2026-11-27', '2026-12-07'), 6)
  assert.equal(usTradingDaysAfter('2026-12-24', '2026-12-28'), 1, '12/25 is a US holiday'); assert.equal(usTradingDaysAfter('2026-12-31', '2027-01-04'), 1, '1/1 is a US holiday')
  assert.equal(usTradingDaysAfter('2026-12-16', '2026-12-18'), 2); assert.equal(usTradingDaysAfter('2026-12-23', '2026-12-28'), 2, '12/24 and 12/28')
  assert.equal(usTradingDaysAfter('2026-11-25', '2026-11-27'), 1, '11/26 Thanksgiving'); assert.equal(usTradingDaysAfter('2026-12-17', '2026-12-16'), -1)
  // 元日が土曜の年の 12/31 (金) は NYSE の取引日 (共有の暦は休場に数えるが、少なく数えると漏れを見逃すので足す)。12/31 が金曜でない年は今までどおり。
  assert.equal(usTradingDaysAfter('2027-12-30', '2027-12-31'), 1, '2028-01-01 is a Saturday'); assert.equal(usTradingDaysAfter('2027-12-30', '2028-01-03'), 2)
  assert.equal(usTradingDaysAfter('2027-12-31', '2028-01-03'), 1); assert.equal(usTradingDaysAfter('2021-12-30', '2022-01-03'), 2, '2022-01-01 is a Saturday')
  assert.equal(usTradingDaysAfter('2026-12-30', '2026-12-31'), 1); assert.equal(usTradingDaysAfter('2027-12-30', '2027-12-30'), 0)
  for (const [a, b] of [['2026-02-30', '2026-03-02'], ['x', '2026-12-17'], ['2026-12-17', '']]) assert.ok(Number.isNaN(usTradingDaysAfter(a, b)))
  // 休みをまたぐ 1 取引日の銘柄は通り (12/25・1/1・週末)、2 取引日足りない銘柄は止まる (休みをまたいでも同じ)。
  {
    const at = (target: string, endDate: string, heldLastDate: string) => {
      const row = { ...ibo, lastObservedTargetDate: target, endDate, heldLastDate, lastSuccessDataDate: heldLastDate }
      const log1 = { ...runLog, slaTargetDate: target }
      const run1 = { ...run, payloadJson: payload({ historyFrom: target, targetEndDate: target, slaTargetDate: target, pendingEmpty: 1 }) }
      return acceptEndedEmpties(1, target, { run: run1, rows: [row] }, log1, { ...withEmpty(1), latest: target })
    }
    assert.equal(at('2026-12-29', '2026-12-28', '2026-12-24')?.tickers.length, 1, 'across 12/25 and the weekend')
    assert.equal(at('2027-01-05', '2027-01-04', '2026-12-31')?.tickers.length, 1, 'across 1/1 and the weekend')
    assert.equal(at('2026-12-22', '2026-12-21', '2026-12-18')?.tickers.length, 1, 'across a weekend')
    assert.equal(at('2026-12-29', '2026-12-28', '2026-12-23'), null, '2 trading days (12/24, 12/28) across 12/25')
    assert.equal(at('2026-12-21', '2026-12-18', '2026-12-16'), null, '2 trading days')
    assert.equal(at('2027-01-06', '2027-01-04', '2026-12-30'), null, '2 trading days (12/31, 1/4) across 1/1')
  }
  // 本物の記録 (plan-20261216/p2-20261219-run/C.out 7 行目、12/19 の確かめ (b)。対象 2026-12-18、空 3 件 CDROW end 12-07 / 最後 11-27、
  // JATT・SYY end 12-17 / 最後 12-16、その日の行が無い 74)。回の数 (対象の数・成功・行) は合わせて作った。
  {
    const target = '2026-12-18'; const log19 = { targets: 11563, activeInvestable: 11563, slaTargetDate: target, succeeded: 11486, rows: 11500 }
    const pay19 = (n: number) => JSON.stringify({ historyFrom: target, targetEndDate: target, forceFullRefresh: false, limit: null, tickers: null, slaTargetDate: target,
      pendingEmpty: n, pendingTargetMissing: 74, temporaryNotFound: 0, deferred: 0, promotionGuardTriggered: false })
    const run19 = (n: number) => ({ id: 1603, status: 'partial', startedAt: 100, finishedAt: 200, totalTickers: 11563, succeeded: 11486, failed: 0, rowsInserted: 11500, payloadJson: pay19(n) })
    const c19 = (n: number) => ({ status: 'partial', failed: 0, pendingEmpty: n, pendingTargetMissing: 74, temporaryNotFound: 0, deferred: 0, promotionGuardTriggered: 'false', latest: target })
    const r = (ticker: string, endDate: string, lastSuccessDataDate: string) => ({ ticker, status: 'PENDING', statusReason: 'EMPTY_RESPONSE', lastObservedTargetDate: target, lastSuccessDataDate, endDate, heldLastDate: lastSuccessDataDate })
    const cdrow = r('CDROW', '2026-12-07', '2026-11-27'); const jatt = r('JATT', '2026-12-17', '2026-12-16'); const syy = r('SYY', '2026-12-17', '2026-12-16')
    assert.equal(acceptEndedEmpties(3, target, { run: run19(3), rows: [cdrow, jatt, syy] }, log19, c19(3)), null, 'CDROW (6 trading days missing) now stops')
    assert.deepEqual(acceptEndedEmpties(2, target, { run: run19(2), rows: [jatt, syy] }, log19, c19(2))?.tickers.map((t) => t.ticker), ['JATT', 'SYY'])
    assert.equal(acceptEndedEmpties(2, target, { run: run19(2), rows: [jatt, syy] }, log19, c19(2), 0), null)
  }
  // 本物の記録 (scratchpad/p3c/empty9/result.txt、12/29 22:03 の読み。回 1635・対象 2026-12-28・全件 11533・成功 11430・行 11466・その日の行が無い 94、
  // payload の historyFrom 2026-12-28・forceFullRefresh false)。空 9 件はどれも end 12-25 (休場日)・最後 12-24 で、最終日まで足りない取引日は 0。
  // 鮮度の記録は data-freshness-guard.log の 2026-12-29T16:30:03Z の回 (expected jp 12-29 / us 12-28、coverage 99.11%、us は would_trigger)。
  // 1 取引日足りない銘柄は、この 9 件の形で持っている最後の日を 12-23 にしたもの (足りないのは 12-24)。名前は前の本物の記録から借りた
  // (IBO は 11/19、JATT・SYY は 12/19、HFSP・PBT は 12/11、CDROW は 12/19 の 2 取引日以上の例で、ここでは最後の日を 12-22 にした)。
  {
    const target = '2026-12-28'; const log29 = { targets: 11533, activeInvestable: 11533, slaTargetDate: target, succeeded: 11430, rows: 11466 }
    const run29 = (n: number) => ({ id: 1635, status: 'partial', startedAt: 1798507810, finishedAt: 1798511354, totalTickers: 11533, succeeded: 11430, failed: 0, rowsInserted: 11466,
      payloadJson: JSON.stringify({ historyFrom: target, targetEndDate: target, slaTargetDate: target, limit: null, tickers: null, forceFullRefresh: false, deferred: 0,
        pendingEmpty: n, pendingTargetMissing: 94, temporaryNotFound: 0, promotionGuardTriggered: false }) })
    const c29 = (n: number) => ({ status: 'partial', failed: 0, pendingEmpty: n, pendingTargetMissing: 94, temporaryNotFound: 0, deferred: 0, promotionGuardTriggered: 'false', latest: target })
    const r29 = (ticker: string, heldLastDate = '2026-12-24') => ({ ticker, status: 'PENDING', statusReason: 'EMPTY_RESPONSE',
      lastObservedTargetDate: target, lastSuccessDataDate: heldLastDate, endDate: '2026-12-25', heldLastDate })
    const nine = ['AYTU', 'CPAC', 'GLCR', 'IBTG', 'IRDM', 'MCTA', 'MKTX', 'PULM', 'RVMDW'].map((ticker) => r29(ticker))
    const oneDay = ['HFSP', 'IBO', 'JATT', 'PBT', 'SYY'].map((ticker) => r29(ticker, '2026-12-23'))
    const twoDays = r29('CDROW', '2026-12-22')
    const at29 = (rows: any[], loggedCount = rows.length) => acceptEndedEmpties(loggedCount, target, { run: run29(loggedCount), rows }, log29, c29(loggedCount))
    assert.equal(usTradingDaysAfter('2026-12-24', '2026-12-25'), 0, '12/25 is a US holiday')
    assert.equal(usTradingDaysAfter('2026-12-23', '2026-12-25'), 1); assert.equal(usTradingDaysAfter('2026-12-22', '2026-12-25'), 2)
    // 0 取引日が 9 件なら通る (数の上限に数えない)。銘柄名と日付は全部残る。
    const pass9 = at29(nine)
    assert.deepEqual(pass9?.tickers.map((t) => t.ticker), ['AYTU', 'CPAC', 'GLCR', 'IBTG', 'IRDM', 'MCTA', 'MKTX', 'PULM', 'RVMDW']); assert.equal(pass9?.runId, 1635)
    assert.deepEqual(pass9?.tickers[0], { ticker: 'AYTU', endDate: '2026-12-25', lastSuccessDataDate: '2026-12-24', heldLastDate: '2026-12-24', missingTradingDays: 0 })
    assert.ok(pass9?.tickers.every((t) => t.endDate === '2026-12-25' && t.heldLastDate === '2026-12-24' && t.missingTradingDays === 0))
    // 0 取引日 9 件と 1 取引日 3 件は通り、1 取引日 4 件なら落ちる。2 取引日が 1 件混ざれば落ちる (1 取引日が 0 件でも)。
    assert.equal(at29([...nine, ...oneDay.slice(0, 3)])?.tickers.filter((t) => t.missingTradingDays === 1).length, 3)
    assert.equal(at29([...nine, ...oneDay.slice(0, 4)]), null, '9 at 0 days + 4 at 1 day')
    assert.equal(at29([...nine, twoDays]), null, 'one ticker 2 trading days short'); assert.equal(at29([twoDays]), null)
    assert.equal(at29([...nine, ...oneDay.slice(0, 2), twoDays]), null)
    // 記録と数が合わない (ログ・回の空の数と、空と記録された銘柄の数)・最後の日が読めない・最終日と同じ日は、1 件でも落ちる。
    assert.equal(at29(nine.slice(0, 8), 9), null); assert.equal(at29([...nine, nine[0]]), null, 'duplicate ticker')
    assert.equal(acceptEndedEmpties(9, target, { run: run29(8), rows: nine }, log29, c29(9)), null)
    for (const heldLastDate of [null, '', '2026/12/24', '2026-12-25', '2026-12-26']) assert.equal(at29([...nine.slice(1), { ...nine[0], heldLastDate }]), null, String(heldLastDate))
    // 鮮度の確かめの全体でも、0 取引日 9 件は通って記録が残り、カバー率が 95% に足りなければ落ちる (空の例外を見る前に止まる)。
    const f29 = { ...freshness, expected: { jp: '2026-12-29', us: target }, dates: { jp: dates('2026-12-29'), us: dates(target) },
      usAutomation: { ...freshness.usAutomation, ingestionStatus: 'partial', ingestionNeedsRetry: true, coveragePct: 99.11 },
      usCoverageHealth: { pmsStatus: 'ok', pmsDate: target, featureStatus: 'ok', featureDate: target },
      actions: [{ key: 'jp-core', state: 'fresh', reason: 'expected=2026-12-29, price=2026-12-29, stale=-' },
        { key: 'us', state: 'would_trigger', reason: 'expected=2026-12-28, price=2026-12-28, stale=-, coverageHealth=pms:ok@2026-12-28/features:ok@2026-12-28, coverage=99.11%, ingestion=partial' }] }
    const whole = checkFreshness(f29, new Date(), c29(9), { run: run29(9), rows: nine }, log29).usIngestion
    assert.equal(whole.status, 'PASS_WITH_RECORDED_PARTIAL_COVERAGE'); assert.equal(whole.pendingEmpty, 9); assert.equal(whole.pendingTargetMissing, 94)
    assert.equal(whole.emptyEndedTickers?.length, 9); assert.equal(whole.emptyEvidenceRunId, 1635)
    let reads = 0
    assert.throws(() => checkFreshness({ ...f29, usAutomation: { ...f29.usAutomation, coveragePct: 94.99 } }, new Date(), c29(9),
      () => { reads += 1; return { run: run29(9), rows: nine } }, log29), /us_partial_coverage_below_95/)
    assert.equal(reads, 0, 'coverage fails before the DB read')
    assert.throws(() => checkFreshness(f29, new Date(), c29(13), { run: run29(13), rows: [...nine, ...oneDay.slice(0, 4)] }, log29), /not_only_target_missing/)
    // 同じ 9 件でも、回が前の期間 (historyFrom が対象の日より前) や全期間の取り込みなら落ちる (空が末尾の期間の答えとは限らないため)。
    const run29with = (over: Record<string, unknown>) => ({ ...run29(9), payloadJson: JSON.stringify({ ...JSON.parse(run29(9).payloadJson), ...over }) })
    for (const over of [{ historyFrom: '2026-12-01' }, { forceFullRefresh: true }, { targetEndDate: '2026-12-29' }])
      assert.equal(acceptEndedEmpties(9, target, { run: run29with(over), rows: nine }, log29, c29(9)), null, JSON.stringify(over))
  }
  for (const endDate of ['2026-11-27', '2026-11-28', null, '2026/11/26']) stop(withEmpty(1), ev([{ ...ibo, endDate }]))
  stop(withEmpty(1), ev([{ ...ibo, lastObservedTargetDate: '2026-11-26' }])); stop(withEmpty(1), ev([{ ...ibo, status: 'PERMANENTLY_UNAVAILABLE' }]))
  stop(withEmpty(1), ev([{ ...ibo, statusReason: 'TARGET_DATE_MISSING' }])); stop(withEmpty(2), ev([ibo, ibo]))
  // 止まるもの (回): ログの回が一部だけ (targets ≠ activeInvestable)・始まりの行が無い・対象の日が違う。
  stop(withEmpty(1), ev([ibo]), { ...runLog, targets: 1 }); stop(withEmpty(1), ev([ibo]), { ...runLog, targets: 12000 }); stop(withEmpty(1), ev([ibo]), null)
  stop(withEmpty(1), ev([ibo]), { ...runLog, slaTargetDate: '2026-11-26' }); stop(withEmpty(1), ev([ibo]), { ...runLog, targets: NaN, activeInvestable: NaN })
  // 止まるもの (DB の回の記録): 無い・終わっていない・ログと数が違う (別の回)・TICKERS・LIMIT 付き・対象の日や空の数が違う・状態が違う・payload が壊れている。
  stop(withEmpty(1), { run: null, rows: [ibo] }); stop(withEmpty(1), ev([ibo], { finishedAt: null }))
  for (const over of [{ totalTickers: 11570 }, { succeeded: 11466 }, { rowsInserted: 11590 }, { status: 'success' }, { payloadJson: '{' },
    { payloadJson: payload({ tickers: ['AAPL'] }) }, { payloadJson: payload({ limit: 100 }) }, { payloadJson: payload({ slaTargetDate: '2026-11-26' }) },
    { payloadJson: payload({ pendingEmpty: 2 }) }, { failed: 1 }, { payloadJson: payload({ pendingTargetMissing: 82 }) }, { payloadJson: payload({ temporaryNotFound: 1 }) },
    { payloadJson: payload({ deferred: 1 }) }, { payloadJson: payload({ promotionGuardTriggered: true }) }, { payloadJson: payload({ pendingTargetMissing: undefined }) },
    // 日次の末尾の取り込みでない回 (前の期間・全期間・対象の終わりの日が違う・記録が無い) も止まる (12/30 の Codex の指摘 3)。
    { payloadJson: payload({ historyFrom: '2026-11-01' }) }, { payloadJson: payload({ historyFrom: '1900-01-01' }) }, { payloadJson: payload({ historyFrom: undefined }) },
    { payloadJson: payload({ targetEndDate: '2026-11-26' }) }, { payloadJson: payload({ targetEndDate: null }) }, { payloadJson: payload({ forceFullRefresh: true }) },
    { payloadJson: payload({ forceFullRefresh: undefined }) }, { payloadJson: payload({ forceFullRefresh: 'false' }) }])
    stop(withEmpty(1), ev([ibo], over))
  // 空の例外があっても、ほかの失敗は今までどおり止まる (取り込みの失敗・残り・一時的な 404・昇格の歯止め・最新日・その日の行が無い 0 件・状態)。
  for (const change of [{ failed: 1 }, { deferred: 1 }, { temporaryNotFound: 1 }, { promotionGuardTriggered: 'true' }, { latest: '2026-11-26' }, { pendingTargetMissing: 0 }, { status: 'failed' }])
    stop({ ...withEmpty(1), ...change }, ev([ibo]))
  assert.throws(() => checkFreshness({ ...partial, usAutomation: { ...partial.usAutomation, coveragePct: 94.99 } }, new Date(), withEmpty(1), ev([ibo]), runLog), /us_partial_coverage_below_95/)
  // DB を読む関数は、全件の回・ほかの安い条件 (止める鍵を含む) が通ったときにだけ呼ばれる (空の数では止めない。0 取引日の銘柄は数えないので、読んで分ける)。
  let calls = 0
  const loader = (target: string) => { calls += 1; assert.equal(target, '2026-11-27'); return ev([ibo]) }
  checkFreshness(partial, new Date(), completion, loader, runLog); assert.equal(calls, 0, 'empty 0: no DB read')
  stop({ ...withEmpty(1), failed: 1 }, loader); stop({ ...withEmpty(1), latest: '2026-11-26' }, loader); stop(withEmpty(1), loader, { ...runLog, targets: 1 })
  assert.throws(() => checkFreshness({ ...partial, activeLocks: ['update_latest'] }, new Date(), withEmpty(1), loader, runLog), /blocking_active_locks/)
  assert.equal(calls, 0, 'no DB read when another condition already fails')
  assert.equal(ok(withEmpty(1), loader).emptyEvidenceRunId, 1532); assert.equal(calls, 1)
  stop(withEmpty(US_EMPTY_ENDED_MAX + 1), loader); assert.equal(calls, 2, 'many empties are read, then stop on the count mismatch')
  assert.deepEqual(acceptEndedEmpties(0, '2026-11-27', null), { tickers: [], runId: null })
  assert.equal(acceptEndedEmpties(Number.NaN, '2026-11-27', ev([ibo]), runLog, withEmpty(1)), null)
  assert.equal(acceptEndedEmpties(1, '2026-11-27', ev([ibo]), runLog, null), null, 'the logged completion is required')
  assert.equal(acceptEndedEmpties(1, '2026-11-27', ev([ibo]), runLog, withEmpty(1))?.runId, 1532)
  // 回のログ: 最後の complete と、その前でいちばん近い fetch start を読む (11/19 の本番のログの 2 回分を書き写し)。前の回を越えない。
  const log = ['US OHLCV fetch start: targets=11566, concurrency=2, slaTargetDate=2026-11-18, activeInvestable=11566',
    'US OHLCV complete: status=partial, succeeded=0, failed=0, pendingEmpty=0, pendingTargetMissing=11566, providerNotFound=0, temporaryNotFound=0, newlyPermanent=0, revertedFromPermanent=0, promotionGuardTriggered=false, deferred=0, rows=303, latest=2026-11-17',
    'US latest update started: expected=2026-11-18, ohlcv=2026-11-17, snapshots=2026-11-17',
    'US OHLCV fetch start: targets=11571, concurrency=2, slaTargetDate=2026-11-18, activeInvestable=11571',
    '[11571/11571] rows=11657, failed=0, empty=1, notFound=0',
    'US OHLCV complete: status=partial, succeeded=11498, failed=0, pendingEmpty=1, pendingTargetMissing=72, providerNotFound=0, temporaryNotFound=0, newlyPermanent=0, revertedFromPermanent=0, promotionGuardTriggered=false, deferred=0, rows=11657, latest=2026-11-18', ''].join('\n')
  assert.deepEqual(parseUsRunLog(log), { targets: 11571, activeInvestable: 11571, slaTargetDate: '2026-11-18', succeeded: 11498, rows: 11657 })
  assert.equal(parseUsRunLog(log.split('\n').filter((row) => !row.startsWith('US OHLCV fetch start: targets=11571')).join('\n')), null, 'must not reach across the previous run')
  assert.equal(parseUsRunLog('nothing\n'), null)
  // 本物の SQLite で、11/19 の本番の値そのもの (回 1532・IBO・対象の日 2026-11-18・end_date 2026-11-17・最後の値 2026-11-11) を読み、そのまま通ることを確かめる。
  // 回 1532 の payload の historyFrom・targetEndDate・forceFullRefresh は 11/19 の写しに無かったので、12/29 の本物の回 1635 の形 (日次の回は対象の日・false) を当てた。
  // 同じ日に別の回で空になった銘柄 (OLD2、今は止まっている) は、回の時間の外なので混ざらない。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-us-empty-'))
  const dbPath = path.join(dir, 'stockboard.db')
  const setup = new DatabaseSync(dbPath)
  setup.exec(`CREATE TABLE market_source_availability (market TEXT, ticker TEXT, source TEXT, status TEXT, status_reason TEXT, terminal_evidence_count INTEGER,
      first_terminal_target_date TEXT, last_terminal_target_date TEXT, last_terminal_run_id INTEGER, last_observation_type TEXT, last_observed_target_date TEXT,
      last_success_data_date TEXT, last_http_status INTEGER, updated_at INTEGER, PRIMARY KEY (market, ticker, source));
    CREATE TABLE market_universe (market TEXT, ticker TEXT, name TEXT, active INTEGER, end_date TEXT, PRIMARY KEY (market, ticker));
    CREATE TABLE market_ohlcv_daily (market TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL, close REAL, PRIMARY KEY (market, ticker, date));
    INSERT INTO market_ohlcv_daily VALUES ('US','IBO','2026-11-10',1), ('US','IBO','2026-11-11',1), ('JP','IBO','2026-11-17',1), ('US','AAPL','2026-11-18',1);
    CREATE TABLE market_data_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, market TEXT NOT NULL, job_type TEXT NOT NULL, status TEXT NOT NULL,
      started_at INTEGER NOT NULL, finished_at INTEGER, total_tickers INTEGER NOT NULL DEFAULT 0, succeeded INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
      rows_inserted INTEGER NOT NULL DEFAULT 0, error_summary TEXT, payload_json TEXT NOT NULL DEFAULT '{}');
    INSERT INTO market_data_runs VALUES (1530,'US','tiingo_ohlcv','partial',1795037424,1795037535,11566,0,0,303,NULL,'{"limit":null,"tickers":null,"slaTargetDate":"2026-11-18","pendingEmpty":0,"pendingTargetMissing":11566,"temporaryNotFound":0,"deferred":0,"promotionGuardTriggered":false}');
    INSERT INTO market_data_runs VALUES (1531,'US','tiingo_universe','success',1795051700,1795051800,0,0,0,0,NULL,'{}');
    INSERT INTO market_data_runs VALUES (1532,'US','tiingo_ohlcv','partial',1795051815,1795056708,11571,11498,0,11657,NULL,'{"historyFrom":"2026-11-18","targetEndDate":"2026-11-18","forceFullRefresh":false,"limit":null,"tickers":null,"slaTargetDate":"2026-11-18","pendingEmpty":1,"pendingTargetMissing":72,"temporaryNotFound":0,"deferred":0,"promotionGuardTriggered":false}');
    INSERT INTO market_source_availability VALUES ('US','IBO','tiingo','PENDING','EMPTY_RESPONSE',0,NULL,NULL,NULL,'EMPTY','2026-11-18','2026-11-11',200,1795056707);
    INSERT INTO market_source_availability VALUES ('US','OLD2','tiingo','PENDING','EMPTY_RESPONSE',0,NULL,NULL,NULL,'EMPTY','2026-11-18','2026-11-01',200,1795037500);
    INSERT INTO market_source_availability VALUES ('US','OLD3','tiingo','PENDING','EMPTY_RESPONSE',0,NULL,NULL,NULL,'EMPTY','2026-11-18','2026-11-01',200,1795051814);
    INSERT INTO market_source_availability VALUES ('US','AAPL','tiingo','AVAILABLE','TARGET_DATE_PRESENT',0,NULL,NULL,NULL,'DATA','2026-11-18','2026-11-18',200,1795056000);
    INSERT INTO market_source_availability VALUES ('JP','IBO','tiingo','PENDING','EMPTY_RESPONSE',0,NULL,NULL,NULL,'EMPTY','2026-11-18',NULL,200,1795056000);
    INSERT INTO market_universe VALUES ('US','IBO','IBO',1,'2026-11-17'), ('US','OLD2','OLD2',0,'2026-11-01'), ('US','AAPL','AAPL',1,'2026-11-18');`)
  setup.close()
  const read = readUsEmptyEvidence(dbPath, '2026-11-18')
  assert.equal(read.run?.id, 1532)
  assert.deepEqual(read.rows, [{ ticker: 'IBO', status: 'PENDING', statusReason: 'EMPTY_RESPONSE', lastObservedTargetDate: '2026-11-18', lastSuccessDataDate: '2026-11-11', endDate: '2026-11-17', heldLastDate: '2026-11-11' }])
  const day = (d: string) => ({ ...partial, expected: { jp: d, us: d }, dates: { jp: dates(d), us: dates(d) },
    usCoverageHealth: { ...partial.usCoverageHealth, pmsDate: d, featureDate: d },
    actions: [{ key: 'jp-core', state: 'fresh' }, { key: 'us', state: 'would_trigger', reason: `expected=${d}, price=${d}, stale=-, coverage=99.37%, ingestion=partial` }] })
  // 11/19 の本物の値 (IBO の最後の値 11-11、end_date 11-17) は足りない取引日が 4 日なので、12/29 の直しの後は止まる。
  assert.throws(() => checkFreshness(day('2026-11-18'), new Date(), parseUsCompletion(log), (target) => readUsEmptyEvidence(dbPath, target), parseUsRunLog(log)), /not_only_target_missing/)
  // 記録の last_success_data_date だけを 11-16 にしても、持っている値 (11-11) が足りないので止まる。値の行を 11-16 まで足すと通る (JP の行は混ざらない)。
  { const fix = new DatabaseSync(dbPath); fix.exec(`UPDATE market_source_availability SET last_success_data_date = '2026-11-16' WHERE market = 'US' AND ticker = 'IBO'`); fix.close() }
  assert.throws(() => checkFreshness(day('2026-11-18'), new Date(), parseUsCompletion(log), (target) => readUsEmptyEvidence(dbPath, target), parseUsRunLog(log)), /not_only_target_missing/)
  { const fix = new DatabaseSync(dbPath); fix.exec(`INSERT INTO market_ohlcv_daily VALUES ('US','IBO','2026-11-12',1), ('US','IBO','2026-11-16',1)`); fix.close() }
  const real = checkFreshness(day('2026-11-18'), new Date(), parseUsCompletion(log), (target) => readUsEmptyEvidence(dbPath, target), parseUsRunLog(log))
  assert.deepEqual(real.usIngestion.emptyEndedTickers, [{ ticker: 'IBO', endDate: '2026-11-17', lastSuccessDataDate: '2026-11-16', heldLastDate: '2026-11-16', missingTradingDays: 1 }])
  assert.equal(real.usIngestion.pendingEmpty, 1); assert.equal(real.usIngestion.pendingTargetMissing, 72); assert.equal(real.usIngestion.emptyEvidenceRunId, 1532)
  // 回の時間の境目: 始まりと同じ秒・終わりと同じ秒に書かれた空の記録は、その回に入る (始まりの 1 秒前は入らない。上の OLD3)。
  {
    const edge = new DatabaseSync(dbPath)
    edge.exec(`UPDATE market_source_availability SET updated_at = 1795051815 WHERE ticker = 'IBO'`)
    edge.close()
    assert.deepEqual(readUsEmptyEvidence(dbPath, '2026-11-18').rows.map((row) => row.ticker), ['IBO'])
    const edge2 = new DatabaseSync(dbPath)
    edge2.exec(`UPDATE market_source_availability SET updated_at = 1795056708 WHERE ticker = 'IBO'`)
    edge2.close()
    assert.deepEqual(readUsEmptyEvidence(dbPath, '2026-11-18').rows.map((row) => row.ticker), ['IBO'])
  }
  // 後から同じ対象日に一部だけの回 (TICKERS 付き) が入ると、DB の最後の回がログの回と合わなくなり止まる。
  const later = new DatabaseSync(dbPath)
  later.exec(`INSERT INTO market_data_runs VALUES (1533,'US','tiingo_ohlcv','partial',1795060000,1795060100,1,0,0,0,NULL,'{"limit":null,"tickers":["IBO"],"slaTargetDate":"2026-11-18","pendingEmpty":1,"pendingTargetMissing":72,"temporaryNotFound":0,"deferred":0,"promotionGuardTriggered":false}')`)
  later.close()
  assert.throws(() => checkFreshness(day('2026-11-18'), new Date(), parseUsCompletion(log), (target) => readUsEmptyEvidence(dbPath, target), parseUsRunLog(log)), /not_only_target_missing/)
  // 読み取りの開き方では書けない (同じ開き方で書き込みを試すと失敗する)。
  const readOnly = new DatabaseSync(dbPath, { readOnly: true, timeout: 30_000 })
  assert.throws(() => readOnly.exec("UPDATE market_universe SET active = 0 WHERE ticker = 'IBO'"), /readonly|read-only/i)
  readOnly.close()
  fs.rmSync(dir, { recursive: true })
  // 記録を読む SQL は読み取りだけ (SELECT)。証明の米国株の記録のファイルに usIngestion (銘柄名・end_date・回の番号) が入る。
  for (const sql of [US_EMPTY_EVIDENCE_SQL, US_LATEST_OHLCV_RUN_SQL]) {
    assert.match(sql, /^SELECT /)
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|PRAGMA|ATTACH)\b/i)
  }
  const proofSource = readFileSync('scripts/create-sma-release-preflight-proof.ts', 'utf8')
  assert.match(proofSource, /new DatabaseSync\(dbPath, \{ readOnly: true/)
  assert.match(proofSource, /evidence\['preflight-us-source\.json'\] = \{[^}]*\.\.\.expected\.usIngestion \}/)
  const writerAt = proofSource.indexOf('fail(`writer_process:'); const freshnessAt = proofSource.indexOf('const expected = checkFreshness(')
  assert.ok(writerAt >= 0 && freshnessAt >= 0 && writerAt < freshnessAt, 'writer processes are checked before the DB may be read')
  // 米国株の取り込みを直接動かしている処理も、書き込み中として止める。
  assert.equal(writerProcesses('3 1 00:01 S node --import tsx scripts/batch-us-ohlcv.ts').length, 1)
  assert.equal(writerProcesses('4 1 00:01 S node --import tsx scripts/batch-us-universe.ts').length, 1)
}
// 代わりの候補は --check でだけ。
const common = ['--release-root=/x', '--artifact=/a', '--runtime=/r', `--baseline=${sha('c')}`]
assert.equal(parseArguments(['--check', '--substitute-candidate', ...common]).substituteCandidate, true)
assert.throws(() => parseArguments(['--write', '--out=/o', '--substitute-candidate', ...common]), /substitute-candidate_is_only_for_--check/)
assert.match(readFileSync('scripts/create-sma-release-preflight-proof.ts', 'utf8'), /candidateKind: args\.substituteCandidate \? 'SUBSTITUTE: 代わりの候補/)
assert.throws(() => checkFreshness({ ...partial, usCoverageHealth: { ...partial.usCoverageHealth, featureDate: '2026-11-26' } }, new Date(), completion), /us_derived_health_not_current/)
assert.throws(() => checkFreshness({ ...partial, actions: [partial.actions[0], { key: 'us', state: 'would_trigger', reason: 'stale=snapshot' }] }, new Date(), completion), /freshness_action:us/)
assert.throws(() => checkFreshness({ ...freshness, usAutomation: { ...freshness.usAutomation, ingestionStatus: 'failed' } }), /us_ingestion:failed/)
assert.throws(() => checkFreshness({ ...freshness, activeLocks: ['weekly'] }), /blocking_active_locks/)
assert.throws(() => checkFreshness({ ...freshness, dates: { ...freshness.dates, jp: dates('2026-11-26') } }), /jp_freshness/)

// 証明: 書き込み中の処理
assert.deepEqual(writerProcesses('1 1 00:01 S node --import tsx scripts/update-latest.ts\n2 1 00:01 S next-server'), ['1 1 00:01 S node --import tsx scripts/update-latest.ts'])
assert.deepEqual(writerProcesses('2 1 00:01 S node scripts/run-trigger-historical-scan-worker.ts'), [])

// 証明の書き先: 本番の場所の中は認めない
const support = path.join(os.homedir(), 'Library', 'Application Support', 'StockBoard')
assert.throws(() => assertOutputDirectory(path.join(support, 'release-state', 'proof'), '/x/release'), /out_inside_production_location/)
assert.throws(() => assertOutputDirectory('/x/release/proof', '/x/release'), /out_inside_production_location/)
assert.throws(() => assertOutputDirectory('/Volumes/OWC Express 1M2 80G/stock-dashboard/proof', '/x/release'), /out_inside_production_location/)
assert.throws(() => assertOutputDirectory('relative/proof', '/x/release'), /normalized_absolute/)
{
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-out-'))
  fs.symlinkSync(support, path.join(scratch, 'link'))  // 本番の場所を指すシンボリックリンクの下は認めない
  assert.throws(() => assertOutputDirectory(path.join(scratch, 'link', 'new'), '/x/release'), /out_inside_production_location/)
  assert.equal(assertOutputDirectory(path.join(scratch, 'new'), '/x/release'), path.join(scratch, 'new'))
  fs.rmSync(scratch, { recursive: true })
}

// --check は何も書かない: ファイルを書く呼び出しは、すべて「--check なら返る」行より後にある。
const proofSource = readFileSync('scripts/create-sma-release-preflight-proof.ts', 'utf8')
const mainBody = proofSource.slice(proofSource.indexOf('async function main()'))
const checkReturn = mainBody.indexOf("status: 'CHECK_PASS', wroteFiles: false")
assert.ok(checkReturn > 0)
const writes = [...mainBody.matchAll(/fs\.(writeFileSync|mkdirSync|appendFileSync|renameSync|rmSync|unlinkSync|cpSync|symlinkSync|copyFileSync)/g)]
assert.ok(writes.length > 0)
for (const write of writes) assert.ok(write.index! > checkReturn, `write before the --check return: ${write[0]}`)
assert.doesNotMatch(proofSource, /launchctl|kickstart|bootout|bootstrap/)
// --check では Web への GET をしない (/api/health は Storage Guard の記録を書くため)。GET は withHttp のときだけ。
const httpBlock = mainBody.indexOf('if (args.withHttp) {')
for (const call of mainBody.matchAll(/getJson\(/g)) assert.ok(call.index! > httpBlock && httpBlock > 0)
assert.match(proofSource, /GIT_OPTIONAL_LOCKS: '0'/)
assert.doesNotMatch(proofSource, /method:\s*'(POST|PUT|PATCH|DELETE)'/)

// 練習: 場所と port
assert.throws(() => assertRehearsalRoot('/Users/yoshio/dev/practice'), /direct child/)
assert.throws(() => assertRehearsalRoot(path.join(REHEARSAL_PARENT, 'a', 'b')), /direct child/)
assert.equal(assertRehearsalRoot(path.join(REHEARSAL_PARENT, '20261121')), path.join(REHEARSAL_PARENT, '20261121'))
assert.deepEqual(Object.values(REHEARSAL_PORTS), [3200, 3205])
// 練習: preview を知らない前の世代のビルドだけ、storage unavailable (503) でも動いていれば足りる
{
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-isolation-'))
  fs.mkdirSync(path.join(fixture, 'server', 'chunks'), { recursive: true })
  fs.writeFileSync(path.join(fixture, 'server', 'chunks', 'a.js'), 'process.env.STOCK_DATA_MOUNT_PATH')
  assert.equal(buildKnowsIsolation(fixture), false)
  fs.writeFileSync(path.join(fixture, 'server', 'chunks', 'b.js'), 'process.env.STOCKBOARD_RUNTIME_SCOPE')
  assert.equal(buildKnowsIsolation(fixture), true)
  fs.rmSync(fixture, { recursive: true })
}
const degraded = { status: 'degraded', appStatus: 'running', storageStatus: 'unavailable' }
assert.equal(rehearsalHealthAccepted(200, { status: 'ok' }, true), true)
assert.equal(rehearsalHealthAccepted(200, { status: 'ok' }, false), true)
assert.equal(rehearsalHealthAccepted(503, degraded, false), true)
assert.equal(rehearsalHealthAccepted(503, degraded, true), false, 'a build that knows preview must report ok')
assert.equal(rehearsalHealthAccepted(503, { ...degraded, storageStatus: 'verifying' }, false), false)
assert.equal(rehearsalHealthAccepted(503, { ...degraded, appStatus: 'stopped' }, false), false)
assert.equal(rehearsalHealthAccepted(500, degraded, false), false)
assert.equal(rehearsalHealthAccepted(503, { ...degraded, status: 'ok' }, false), false)
assert.equal(rehearsalHealthAccepted(503, { appStatus: 'running', storageStatus: 'unavailable' }, false), false)
const rehearsalSource = readFileSync('scripts/rehearse-web-analog-release.ts', 'utf8')
assert.doesNotMatch(rehearsalSource, /\/bin\/launchctl|'launchctl'/)
assert.doesNotMatch(rehearsalSource, /stock-dashboard-release-7df6c23|Application Support/)
assert.doesNotMatch(rehearsalSource, /'worktree', 'add'/, 'the rehearsal must not register worktrees in the shared repository')
assert.match(rehearsalSource, /assertOwcDevelopmentVolume\(\)/)

console.log('test-release-proof-tools: ok')
