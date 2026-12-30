import assert from 'node:assert/strict'
import { expectedLatestTradingDate } from '@/lib/server/data-freshness'
import { expectedLatestUsTradingDate } from '@/lib/server/us-data-freshness'
import {
  US_DAILY_UPDATE_COMPLETE_AT_KEY,
  US_DAILY_UPDATE_COMPLETE_DATE_KEY,
  US_DAILY_UPDATE_DONE_DATE_KEY,
  US_UPDATE_LAUNCHD_WEEKDAYS,
  decideUsUpdateStart,
  US_DAILY_UPDATE_FAILED_DATE_KEY,
  US_DAILY_UPDATE_FAILED_STAGES_KEY,
  usDailyUpdateExitPlan,
  usDailyUpdateFailedPlan,
  usDailyUpdateMarkerPlan,
  usDailyUpdateStatus,
  usUpdateRunOptions,
  usUpdateScheduleTimes,
  type UsUpdateStartDeps,
} from '@/lib/server/us-update-schedule'

const usCases = [
  ['Saturday after EOD ready', '2026-07-25T04:00:00.000Z', '2026-07-24'],
  ['Saturday before EOD ready', '2026-07-24T20:00:00.000Z', '2026-07-23'],
  ['Monday after EOD ready', '2026-07-27T00:00:00.000Z', '2026-07-24'],
  ['Monday before EOD ready', '2026-07-26T20:00:00.000Z', '2026-07-24'],
  ['Tuesday after EOD ready', '2026-07-27T22:00:00.000Z', '2026-07-27'],
  ['US Good Friday', '2026-04-04T00:00:00.000Z', '2026-04-02'],
  ['US Independence Day observed', '2026-07-04T00:00:00.000Z', '2026-07-02'],
  ['US Thanksgiving', '2026-11-27T00:00:00.000Z', '2026-11-25'],
  ['US Juneteenth', '2026-06-20T00:00:00.000Z', '2026-06-18'],
] as const

for (const [name, input, expected] of usCases) {
  assert.equal(expectedLatestUsTradingDate(new Date(input)), expected, name)
}

const jpCases = [
  ['JP business day after ready', '2026-07-24T08:00:00.000Z', '2026-07-24'],
  ['JP business day before ready', '2026-07-23T22:00:00.000Z', '2026-07-23'],
  ['JP Marine Day after ready', '2026-07-20T08:00:00.000Z', '2026-07-17'],
  ['JP substitute holiday after ready', '2026-05-06T08:00:00.000Z', '2026-05-01'],
  ['JP Saturday', '2026-07-25T04:00:00.000Z', '2026-07-24'],
] as const

for (const [name, input, expected] of jpCases) {
  assert.equal(expectedLatestTradingDate(new Date(input)), expected, name)
}

// 米国株の更新の枠（2026-12-30 オーナー決定 ②-6）: 06:30 はやめ、07:30〜10:15 は 15 分おきの軽い確かめ、10:30 は全銘柄。
assert.deepEqual(usUpdateScheduleTimes(), [
  [7, 30], [7, 45], [8, 0], [8, 15], [8, 30], [8, 45], [9, 0], [9, 15], [9, 30], [9, 45], [10, 0], [10, 15], [10, 30],
])
assert.deepEqual([...US_UPDATE_LAUNCHD_WEEKDAYS], [2, 3, 4, 5, 6], 'JST の火〜土だけ')

// 回の形は JST の時計で決まる。夏（7/28）も冬（12/29）も同じ UTC の時刻で同じ形になる（米国の夏時間で動かない）。
const jst = (date: string, time: string) => new Date(`${date}T${time}:00+09:00`)
for (const day of ['2026-07-28', '2026-12-29']) {
  assert.equal(usUpdateRunOptions(jst(day, '07:30')).mode, 'light', `${day} 07:30 light`)
  assert.equal(usUpdateRunOptions(jst(day, '10:15')).mode, 'light', `${day} 10:15 light`)
  assert.equal(usUpdateRunOptions(jst(day, '10:29')).mode, 'light', `${day} 10:29 light`)
  assert.equal(usUpdateRunOptions(jst(day, '10:30')).mode, 'full', `${day} 10:30 full (light check skipped)`)
  assert.equal(usUpdateRunOptions(jst(day, '11:05')).mode, 'full', `${day} late wake after 10:30 is full`)
  // 見張りが 08:05 に起こしても軽い確かめになり、全銘柄を聞き直さない。
  assert.equal(usUpdateRunOptions(jst(day, '08:05')).mode, 'light', `${day} watchdog kickstart before 10:30 is light`)
  assert.equal(usUpdateRunOptions(jst(day, '10:30')).rerunWhenDone, false)
}
assert.equal(jst('2026-07-28', '10:30').toISOString(), '2026-07-28T01:30:00.000Z')
assert.deepEqual(usUpdateRunOptions(jst('2026-12-29', '08:00'), { US_UPDATE_RUN_MODE: 'full' }), { mode: 'full', rerunWhenDone: false })
assert.deepEqual(usUpdateRunOptions(jst('2026-12-29', '12:00'), { US_UPDATE_RUN_MODE: 'light' }), { mode: 'light', rerunWhenDone: false })
assert.deepEqual(usUpdateRunOptions(jst('2026-12-29', '08:00'), { US_FORCE_OHLCV_REFRESH: '1' }), { mode: 'full', rerunWhenDone: true })
assert.deepEqual(usUpdateRunOptions(jst('2026-12-29', '08:00'), { US_UPDATE_RERUN_WHEN_DONE: '1' }), { mode: 'light', rerunWhenDone: true })
// 期待する日付の切り替えは 06:30 のまま。
assert.equal(expectedLatestUsTradingDate(jst('2026-12-29', '06:29')), '2026-12-24')
assert.equal(expectedLatestUsTradingDate(jst('2026-12-29', '06:30')), '2026-12-28')

// Tiingo の偽物。本物の通信はしない。終わりの印は us_analytics_metadata の代わりの Map に書く。
type Fake = {
  store: Map<string, string>
  coverage: number
  stale: string[]
  tiingo: Set<string>
  throws?: boolean
  heavyMl?: boolean
  calls: string[]
}
const fakeDeps = (fake: Fake): UsUpdateStartDeps => ({
  completion: async () => ({
    completeExpectedDate: fake.store.get(US_DAILY_UPDATE_COMPLETE_DATE_KEY) ?? null,
    doneExpectedDate: fake.store.get(US_DAILY_UPDATE_DONE_DATE_KEY) ?? null,
    failedExpectedDate: fake.store.get(US_DAILY_UPDATE_FAILED_DATE_KEY) ?? null,
  }),
  priceCoveragePct: async () => fake.coverage,
  staleSampleTickers: async (_expected, limit) => fake.stale.slice(0, limit),
  tiingoHasDate: async (ticker) => {
    fake.calls.push(ticker)
    if (fake.throws) throw new Error('Tiingo /tiingo/daily/x/prices failed: HTTP 429')
    return fake.tiingo.has(ticker)
  },
  heavyMlActive: () => fake.heavyMl ?? false,
})
// writeUsAnalyticsMetadata と同じく、書いたキーだけを上書きする。
const writeMarker = (fake: Fake, plan: { write: Array<[string, string]>; remove: string[] } | null) => {
  for (const key of plan?.remove ?? []) fake.store.delete(key)
  for (const [key, value] of plan?.write ?? []) fake.store.set(key, value)
}
const expectedUs = '2026-12-28'
const previousUs = '2026-12-24'
const light = { mode: 'light' as const, rerunWhenDone: false, expected: expectedUs, minimumCoveragePct: 95 }
const full = { ...light, mode: 'full' as const }
const sample = ['NVDA', 'AAPL', 'MSFT', 'AMZN', 'TSLA', 'META']
const markedStore = (date: string) => new Map([
  [US_DAILY_UPDATE_COMPLETE_DATE_KEY, date],
  [US_DAILY_UPDATE_DONE_DATE_KEY, date],
])
const fake = (overrides: Partial<Fake> = {}): Fake => ({
  store: markedStore(previousUs), coverage: 0, stale: [...sample], tiingo: new Set(), calls: [], ...overrides,
})
const entry = {
  expected: expectedUs, finalOhlcv: expectedUs, coveragePct: 99.2, minimumCoveragePct: 95, mlSkipped: false,
  ohlcvComplete: true, failedStages: [] as string[], now: new Date('2026-12-29T00:20:00Z'),
}

async function decisionTests(): Promise<void> {
  // 届いていない: 5 銘柄だけ聞いて「まだ」で抜ける。
  const notYet = fake()
  const notYetDecision = await decideUsUpdateStart(light, fakeDeps(notYet))
  assert.equal(notYetDecision.action, 'skip')
  assert.equal(notYetDecision.reason, 'not_yet')
  assert.deepEqual(notYet.calls, ['NVDA', 'AAPL', 'MSFT', 'AMZN', 'TSLA'], 'light check asks only 5 tickers')

  // 届いた: 見つけた所で聞くのをやめ、全銘柄の更新を始める。
  const found = fake({ tiingo: new Set(['AAPL']) })
  const foundDecision = await decideUsUpdateStart(light, fakeDeps(found))
  assert.deepEqual([foundDecision.action, foundDecision.reason, foundDecision.found], ['run', 'tiingo_has_expected', ['AAPL']])
  assert.deepEqual(found.calls, ['NVDA', 'AAPL'])

  // 回数の上限などの失敗は「まだ」と同じ。全銘柄には進まない。
  const failing = fake({ throws: true })
  const failingDecision = await decideUsUpdateStart(light, fakeDeps(failing))
  assert.deepEqual([failingDecision.action, failingDecision.reason, failingDecision.errors], ['skip', 'not_yet', 5])

  // 10:30 の回は確かめを飛ばす（Tiingo に聞かない）。
  const fullFake = fake()
  assert.deepEqual(
    [(await decideUsUpdateStart(full, fakeDeps(fullFake))).action, fullFake.calls.length],
    ['run', 0],
  )
  assert.equal((await decideUsUpdateStart(full, fakeDeps(fake()))).reason, 'full_slot')

  // 今日の期待する日付の更新が済んでいれば（done）、軽い回も 10:30 の回もすぐ抜ける。
  for (const input of [light, full]) {
    const done = fake({ store: markedStore(expectedUs), tiingo: new Set(sample) })
    const decision = await decideUsUpdateStart(input, fakeDeps(done))
    assert.deepEqual([decision.action, decision.reason, done.calls.length], ['skip', 'already_complete', 0], input.mode)
  }
  // 手で US_FORCE_* を付けたときは、終わりの印を見ない。
  assert.equal((await decideUsUpdateStart({ ...full, rerunWhenDone: true }, fakeDeps(fake({ store: markedStore(expectedUs) })))).action, 'run')

  // 値はもう届いている（前の回が後ろの段で見送った）: Tiingo に聞かずに後ろの段をやり直す。重い ML の間は待つ。
  const downstream = fake({ coverage: 99.1 })
  assert.equal((await decideUsUpdateStart(light, fakeDeps(downstream))).reason, 'downstream_pending')
  assert.equal(downstream.calls.length, 0)
  assert.equal((await decideUsUpdateStart(light, fakeDeps(fake({ coverage: 99.1, heavyMl: true })))).reason, 'heavy_ml_active')
  assert.equal((await decideUsUpdateStart(light, fakeDeps(fake({ stale: [] })))).reason, 'no_sample')

  // 被覆の関所: 数銘柄だけ先に届き、残りが遅れた日。見送りの回は終わりの印を書かず、次の枠がやり直す。
  const day = fake({ tiingo: new Set(['NVDA', 'AAPL']) })
  assert.equal((await decideUsUpdateStart(light, fakeDeps(day))).action, 'run', '08:00 slot finds the first tickers')
  day.stale = ['MSFT', 'AMZN', 'TSLA', 'META']
  day.coverage = 40
  const deferred = usDailyUpdateMarkerPlan({ ...entry, coveragePct: 40, ohlcvComplete: false })
  assert.equal(deferred, null, 'a run deferred by the coverage gate is not marked')
  writeMarker(day, deferred)
  day.calls = []
  const stillLate = await decideUsUpdateStart(light, fakeDeps(day))
  assert.deepEqual([stillLate.action, stillLate.reason], ['skip', 'not_yet'], '08:15 slot asks only the stale tickers')
  assert.deepEqual(day.calls, ['MSFT', 'AMZN', 'TSLA', 'META'])
  day.tiingo.add('TSLA')
  const retry = await decideUsUpdateStart(light, fakeDeps(day))
  assert.deepEqual([retry.action, retry.reason, retry.found], ['run', 'tiingo_has_expected', ['TSLA']], '08:30 slot retries')
  assert.equal((await decideUsUpdateStart(full, fakeDeps({ ...day, tiingo: new Set() }))).action, 'run', '10:30 retries anyway')

  // 直し 1: 被覆は 95% 以上でも価格の取得が partial の回は done にしない。後ろの段は公開するが、後の枠と 10:30 がやり直す。
  day.coverage = 99.1
  day.stale = ['META']
  day.tiingo = new Set()
  const partialMarker = usDailyUpdateMarkerPlan({ ...entry, coveragePct: 99.1, ohlcvComplete: false })
  assert.deepEqual(partialMarker?.write.map(([key]) => key), [US_DAILY_UPDATE_COMPLETE_DATE_KEY, US_DAILY_UPDATE_COMPLETE_AT_KEY])
  writeMarker(day, partialMarker)
  day.calls = []
  const afterPartial = await decideUsUpdateStart(light, fakeDeps(day))
  assert.deepEqual([afterPartial.action, afterPartial.reason], ['skip', 'not_yet'], 'a partial run is not done: the next slot asks the missing tickers')
  assert.deepEqual(day.calls, ['META'], 'and does not rerun the later stages unless a missing ticker arrived')
  day.tiingo.add('META')
  assert.equal((await decideUsUpdateStart(light, fakeDeps(day))).action, 'run', 'a missing ticker arrived: retry')
  assert.equal((await decideUsUpdateStart(light, fakeDeps({ ...day, stale: [] }))).action, 'skip', 'nothing to ask: wait for 10:30')
  assert.deepEqual(
    [(await decideUsUpdateStart(full, fakeDeps(day))).action, (await decideUsUpdateStart(full, fakeDeps(day))).reason],
    ['run', 'full_slot'],
    '10:30 retries a partial run',
  )
  // 13:30 の知らせは「最後の段まで終わった」で決まる。partial の日に「終わっていない」は出ない。
  assert.equal(usDailyUpdateStatus({
    now: jst('2026-12-29', '13:30'), expected: expectedUs, latestPriceDate: expectedUs, priceCoveragePct: 99.1,
    completedExpectedDate: day.store.get(US_DAILY_UPDATE_COMPLETE_DATE_KEY) ?? null,
  }).notice, null)
  // 10:30 の回で価格の取得も complete になれば done。後の枠はすぐ抜ける。
  writeMarker(day, usDailyUpdateMarkerPlan(entry))
  assert.equal(day.store.get(US_DAILY_UPDATE_DONE_DATE_KEY), expectedUs)
  assert.equal((await decideUsUpdateStart(light, fakeDeps(day))).reason, 'already_complete', 'the slot after a complete run exits at once')

  // 直し 2（2 周目）: 段が失敗した回は complete・done を消して失敗の印を書く。軽い枠は後ろの段を回さず 10:30 を待つ。
  const stageFailed = fake({ coverage: 99.1, tiingo: new Set(sample) })
  const failedMarker = usDailyUpdateMarkerPlan({ ...entry, failedStages: ['batch:two-year-line-serving'] })
  writeMarker(stageFailed, failedMarker)
  assert.equal(stageFailed.store.get(US_DAILY_UPDATE_FAILED_STAGES_KEY), 'batch:two-year-line-serving')
  const waitAfterFailure = await decideUsUpdateStart(light, fakeDeps(stageFailed))
  assert.deepEqual([waitAfterFailure.action, waitAfterFailure.reason], ['skip', 'stage_failed_wait_1030'], 'light slots do not rerun the pipeline')
  assert.equal(stageFailed.calls.length, 0)
  assert.equal((await decideUsUpdateStart(full, fakeDeps(stageFailed))).reason, 'full_slot', '10:30 ignores the failed marker')
  assert.equal((await decideUsUpdateStart({ ...light, rerunWhenDone: true }, fakeDeps(stageFailed))).action, 'run', 'US_FORCE_* ignores it too')
  // 止まった回（例外）も同じ形の失敗の印になる。
  assert.deepEqual(usDailyUpdateFailedPlan(expectedUs, ['fatal:batch:us-ml-daily'], new Date()).remove, failedMarker?.remove)

  // 直し 1（2 周目）: partial で complete → 残りが届いてやり直し → その回で段が失敗。古い complete を残さない。
  const stale = fake({ coverage: 99.1, stale: ['META'], tiingo: new Set() })
  writeMarker(stale, usDailyUpdateMarkerPlan({ ...entry, ohlcvComplete: false }))
  stale.tiingo.add('META')
  assert.equal((await decideUsUpdateStart(light, fakeDeps(stale))).action, 'run', 'missing ticker arrived: rerun')
  writeMarker(stale, usDailyUpdateMarkerPlan({ ...entry, ohlcvComplete: false, failedStages: ['current-serving-projection'] }))
  assert.equal(stale.store.get(US_DAILY_UPDATE_COMPLETE_DATE_KEY), undefined, 'the old complete marker is removed')
  assert.equal(stale.store.get(US_DAILY_UPDATE_DONE_DATE_KEY), undefined)
  assert.equal(usDailyUpdateStatus({
    now: jst('2026-12-29', '13:30'), expected: expectedUs, latestPriceDate: expectedUs, priceCoveragePct: 99.1,
    completedExpectedDate: stale.store.get(US_DAILY_UPDATE_COMPLETE_DATE_KEY) ?? null,
  }).notice, '終わっていない', '13:30 shows the failed run as not finished')
  assert.equal((await decideUsUpdateStart(light, fakeDeps(stale))).reason, 'stage_failed_wait_1030', 'even though META arrived')
  // 10:30 の回が段の失敗なく終われば、失敗の印を消し complete・done を書く。後の枠はすぐ抜ける。
  writeMarker(stale, usDailyUpdateMarkerPlan(entry))
  assert.equal(stale.store.get(US_DAILY_UPDATE_FAILED_DATE_KEY), undefined, 'a clean run removes the failed marker')
  assert.equal((await decideUsUpdateStart(light, fakeDeps(stale))).reason, 'already_complete')

  // 直し（確かめの回）: 段が失敗した後に早い return（重い ML の見送りなど）で抜けても、出口で失敗の印を書く。
  const earlyReturn = fake({ store: markedStore(expectedUs), coverage: 99.1, tiingo: new Set(sample) })
  writeMarker(earlyReturn, usDailyUpdateExitPlan({
    expected: expectedUs, failedStages: ['batch:two-year-line-serving'], markersWritten: false, now: new Date(),
  }))
  assert.equal(earlyReturn.store.get(US_DAILY_UPDATE_COMPLETE_DATE_KEY), undefined, 'the old complete is removed on an early return')
  assert.equal(earlyReturn.store.get(US_DAILY_UPDATE_DONE_DATE_KEY), undefined)
  assert.equal(earlyReturn.store.get(US_DAILY_UPDATE_FAILED_DATE_KEY), expectedUs)
  assert.equal((await decideUsUpdateStart(light, fakeDeps(earlyReturn))).reason, 'stage_failed_wait_1030')
  assert.equal(earlyReturn.calls.length, 0)
  // 失敗の無い回・終わりで印を書いた回は、出口で何も書かない（二重に書かない）。
  assert.equal(usDailyUpdateExitPlan({ expected: expectedUs, failedStages: [], markersWritten: false, now: new Date() }), null)
  assert.equal(usDailyUpdateExitPlan({ expected: expectedUs, failedStages: ['x'], markersWritten: true, now: new Date() }), null)

  // 古い日付のまま進めた回・ML を飛ばした回も、終わりの印を書かない。
  assert.equal(usDailyUpdateMarkerPlan({ ...entry, finalOhlcv: '2026-12-24' }), null)
  assert.equal(usDailyUpdateMarkerPlan({ ...entry, mlSkipped: true }), null)
}

// 11:30「届いていない」・13:30「終わっていない」。締め切りは期待する日付の翌日（JST）の時刻。
const status = (now: Date, expected: string, overrides: Partial<Parameters<typeof usDailyUpdateStatus>[0]> = {}) => usDailyUpdateStatus({
  now, expected, latestPriceDate: '2000-01-01', priceCoveragePct: 0, completedExpectedDate: null, ...overrides,
})
const noticeCases = [
  // [name, now, expected, overrides, state, notice]
  ['winter 11:29', jst('2026-12-29', '11:29'), '2026-12-28', {}, 'pending', null],
  ['winter 11:30 not arrived', jst('2026-12-29', '11:30'), '2026-12-28', {}, 'not_arrived', '届いていない'],
  ['summer 11:30 not arrived', jst('2026-07-28', '11:30'), '2026-07-27', {}, 'not_arrived', '届いていない'],
  ['partial coverage counts as not arrived', jst('2026-12-29', '11:30'), '2026-12-28', { latestPriceDate: '2026-12-28', priceCoveragePct: 40 }, 'not_arrived', '届いていない'],
  ['arrived, still running at 13:29', jst('2026-12-29', '13:29'), '2026-12-28', { latestPriceDate: '2026-12-28', priceCoveragePct: 99 }, 'pending', null],
  ['winter 13:30 not finished', jst('2026-12-29', '13:30'), '2026-12-28', { latestPriceDate: '2026-12-28', priceCoveragePct: 99 }, 'not_finished', '終わっていない'],
  ['summer 13:30 not finished', jst('2026-07-28', '13:30'), '2026-07-27', { latestPriceDate: '2026-07-27', priceCoveragePct: 99 }, 'not_finished', '終わっていない'],
  // わざと: 13:30 を過ぎても値が届いていなければ原因の「届いていない」を出す（notFinished も true で返す。下で確かめる）。
  ['13:30 not arrived keeps the cause (deliberate)', jst('2026-12-29', '13:30'), '2026-12-28', {}, 'not_arrived', '届いていない'],
  ['complete', jst('2026-12-29', '13:30'), '2026-12-28', { completedExpectedDate: '2026-12-28' }, 'complete', null],
  // 日本の祝日（成人の日 2027-01-11）は米国の取引日。翌日 1/12 の 11:30 に知らせる。
  ['US trading day on a JP holiday', jst('2027-01-12', '11:30'), '2027-01-11', { latestPriceDate: '2027-01-08' }, 'not_arrived', '届いていない'],
  // 日本の祝日（文化の日 2026-11-03、米国の冬時間の最初の週）も、米国の暦で決める。
  ['JP holiday Tuesday, first winter week', jst('2026-11-03', '11:30'), '2026-11-02', { latestPriceDate: '2026-10-30' }, 'not_arrived', '届いていない'],
  // 米国の休みの翌日（12/26、期待する日付は 12/24 のまま）は、前の日に終わっていれば知らせない。
  ['US holiday next day', jst('2026-12-26', '13:30'), '2026-12-24', { completedExpectedDate: '2026-12-24' }, 'complete', null],
  // 翌朝 06:30 より前は、まだ前の期待する日付。締め切りを過ぎたままなら知らせ続ける。
  ['next morning before 06:30', jst('2026-12-30', '05:00'), '2026-12-28', { latestPriceDate: '2026-12-28', priceCoveragePct: 99 }, 'not_finished', '終わっていない'],
] as const
for (const [name, now, expected, overrides, state, notice] of noticeCases) {
  const result = status(now, expected, overrides)
  assert.equal(expected, expectedLatestUsTradingDate(now), `${name}: expected date`)
  assert.equal(result.state, state, name)
  assert.equal(result.notice, notice, name)
}
assert.equal(status(jst('2026-12-29', '09:00'), '2026-12-28').notArrivedAt, '2026-12-29T02:30:00.000Z')
assert.equal(status(jst('2026-07-28', '09:00'), '2026-07-27').notFinishedAt, '2026-07-28T04:30:00.000Z')
assert.equal(status(jst('2026-12-29', '13:30'), '2026-12-28').notFinished, true, 'both flags are exposed')

decisionTests().then(() => {
  console.log(`data freshness date tests passed: ${usCases.length + jpCases.length + noticeCases.length}`)
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
