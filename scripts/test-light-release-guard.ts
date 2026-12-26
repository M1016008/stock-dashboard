// 「軽い配置」の安全の決まり（lib/release/light-release-guard.ts）を確かめる。本番・DB には触らない（一時フォルダだけ）。
// 時刻の例は P3a の手順書（plan-20261221/p3a/day-commands-p3a.md の 2.）の db-maintenance 12:30・15:28、earnings-refresh 14:08 と、
// 設計書 7 章の窓の例（平日 13:30〜14:00、日曜 13:00〜15:00）に合わせた。2026-12-22 は火曜、12-26 は土曜、12-27 は日曜。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  LIGHT_RELEASE_APPROVAL_KIND,
  approvalClaimSha256,
  approvalProblems,
  claimSingleRun,
  classificationProblems,
  formatNotice,
  sha256,
  stopFileProblem,
  timeProblems,
  type LightReleaseApproval,
} from '@/lib/release/light-release-guard'

const at = (local: string) => Date.parse(`${local}+09:00`)
const CANDIDATE = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const approval: LightReleaseApproval = {
  kind: LIGHT_RELEASE_APPROVAL_KIND, action: 'deploy', candidate: CANDIDATE, base: BASE,
  prepareRecordSha256: 'c'.repeat(64), classificationSha256: 'd'.repeat(64),
  window: { start: '2026-12-22T13:30:00+09:00', end: '2026-12-22T14:30:00+09:00' }, expiresAt: '2026-12-22T14:30:00+09:00', maxRuns: 1,
}
const actual = { prepareRecordSha256: 'c'.repeat(64), classificationSha256: 'd'.repeat(64), candidate: CANDIDATE, base: BASE }

// ─── 1. 承認ファイル ───
assert.deepEqual(approvalProblems(approval, actual), [])
assert.deepEqual(approvalProblems(null, actual), ['approval is not an object'])
assert.deepEqual(approvalProblems({ ...approval, candidate: 'e'.repeat(40) }, actual), ['candidate commit'])
assert.deepEqual(approvalProblems(approval, { ...actual, base: 'f'.repeat(40) }), ['base commit'])
assert.deepEqual(approvalProblems(approval, { ...actual, prepareRecordSha256: 'e'.repeat(64) }), ['prepare record sha256'])
assert.deepEqual(approvalProblems(approval, { ...actual, classificationSha256: 'e'.repeat(64) }), ['classification sha256'])
assert.deepEqual(approvalProblems({ ...approval, maxRuns: 2 }, actual), ['maxRuns must be 1'])
assert.deepEqual(approvalProblems({ ...approval, kind: 'other' }, actual), ['approval kind'])
assert.deepEqual(approvalProblems({ ...approval, action: 'promote' }, actual), ['approval action'])
assert.match(approvalProblems({ ...approval, window: { start: '2026-12-22T13:30:00', end: approval.window.end } }, actual).join(), /must carry a time zone/)
assert.deepEqual(approvalProblems({ ...approval, window: { start: approval.window.end, end: approval.window.start } }, actual), ['window.start must be before window.end'])
assert.deepEqual(approvalProblems({ ...approval, expiresAt: '2026-12-22T14:00:00+09:00' }, actual), ['window.end must not be after expiresAt'])

// ─── 3. 時刻の窓 ───
const calendarTimes = [
  { label: 'db-maintenance', days: [0, 1, 2, 3, 4, 5, 6], time: '12:30' },
  { label: 'earnings-refresh', days: [0, 1, 2, 3, 4, 5, 6], time: '14:08' },
  { label: 'db-maintenance', days: [0, 1, 2, 3, 4, 5, 6], time: '15:28' },
]
assert.deepEqual(timeProblems({ now: at('2026-12-22T13:31:00'), approval, calendarTimes }), [])
// 13:35 からの 20 分は 13:55 まで → earnings-refresh の 15 分前（13:53）に当たる
assert.deepEqual(timeProblems({ now: at('2026-12-22T13:35:00'), approval, calendarTimes }), ['overlaps earnings-refresh ±15 min'])
assert.deepEqual(timeProblems({ now: at('2026-12-22T13:20:00'), approval, calendarTimes }), ['before the approved window'])
assert.deepEqual(timeProblems({ now: at('2026-12-22T14:15:00'), approval }), ['not enough time left in the approved window'])
assert.ok(timeProblems({ now: at('2026-12-22T14:31:00'), approval }).includes('approval expired'))
const windowOf = (start: string, end: string) => ({ window: { start: `${start}+09:00`, end: `${end}+09:00` }, expiresAt: `${end}+09:00` })
// 決まった時間: 土曜の昼は米国株、平日の 21 時台は日本株の日次、22:30 からは ML、日付をまたいでも見る
assert.deepEqual(timeProblems({ now: at('2026-12-26T12:00:00'), approval: windowOf('2026-12-26T11:00:00', '2026-12-26T15:00:00') }), ['overlaps US update and ML'])
assert.deepEqual(timeProblems({ now: at('2026-12-22T21:10:00'), approval: windowOf('2026-12-22T21:00:00', '2026-12-22T22:00:00') }), ['overlaps JP daily update (21:10)'])
assert.deepEqual(timeProblems({ now: at('2026-12-22T16:15:00'), approval: windowOf('2026-12-22T16:00:00', '2026-12-22T17:00:00') }), ['overlaps JP daily update'])
assert.deepEqual(timeProblems({ now: at('2026-12-21T23:50:00'), approval: windowOf('2026-12-21T23:00:00', '2026-12-22T01:00:00') }), ['overlaps ML learning'])
// 日曜の 13:00〜15:00 は、決まった時間に当たらない（日曜は日本株の日次も米国株も無い）
assert.deepEqual(timeProblems({ now: at('2026-12-27T13:00:00'), approval: windowOf('2026-12-27T13:00:00', '2026-12-27T15:00:00') }), [])
// 週次の Backup の日・ほかに渡された時間
assert.deepEqual(timeProblems({ now: at('2026-12-27T13:00:00'), approval: windowOf('2026-12-27T13:00:00', '2026-12-27T15:00:00'), blackoutDates: ['2026-12-27'] }), ['overlaps blackout date 2026-12-27'])
assert.deepEqual(timeProblems({ now: at('2026-12-27T13:00:00'), approval: windowOf('2026-12-27T13:00:00', '2026-12-27T15:00:00'),
  extraBlackouts: [{ label: 'quiet', days: [0], start: '13:10', end: '13:30' }] }), ['overlaps quiet'])

// ─── 4. LIGHT のときだけ ───
const json = JSON.stringify({ verdict: 'LIGHT', reasons: [] })
assert.deepEqual(classificationProblems({ verdict: 'LIGHT', sha256: sha256(json) }, { verdict: 'LIGHT', json }), [])
assert.deepEqual(classificationProblems({ verdict: 'FULL', sha256: sha256(json) }, { verdict: 'LIGHT', json }), ['prepared classification is FULL'])
assert.deepEqual(classificationProblems({ verdict: 'LIGHT', sha256: sha256(json) }, { verdict: 'LIGHT', json: `${json} ` }), ["today's classification differs from the prepared one"])

// ─── 2・8. 1 回だけ・やめる印 ───
const directory = mkdtempSync(path.join(os.tmpdir(), 'light-release-guard-'))
try {
  const stop = path.join(directory, 'STOP_LIGHT_RELEASE')
  assert.equal(stopFileProblem(stop), null)
  writeFileSync(stop, '')
  assert.match(stopFileProblem(stop)!, /stop file present/)
  const approvalSha = sha256(JSON.stringify(approval))
  const first = claimSingleRun(path.join(directory, 'markers'), approvalSha, 'deploy')
  assert.ok(first && first.endsWith(`light-release-${approvalSha}.claimed`))
  assert.equal(claimSingleRun(path.join(directory, 'markers'), approvalSha, 'deploy again'), null)
  assert.throws(() => claimSingleRun(directory, 'x', 'bad'), /64 hex/)
  // 印の名前は中身から（キーの順・時刻の書き方では変わらない。値を変えれば別の承認）
  const { window, ...rest } = approval
  assert.equal(approvalClaimSha256({ window: { end: '2026-12-22T05:30:00Z', start: '2026-12-22T04:30:00.000Z' }, ...rest }), approvalClaimSha256(approval))
  assert.notEqual(approvalClaimSha256({ ...approval, window: { ...window, end: '2026-12-22T14:00:00+09:00' } }), approvalClaimSha256(approval))
  assert.notEqual(approvalClaimSha256({ ...approval, action: 'rollback' }), approvalClaimSha256(approval))
} finally {
  rmSync(directory, { recursive: true, force: true })
}

// ─── 7. 知らせの形 ───
assert.equal(formatNotice({ phase: 'stop', step: 'proof', webBuildId: 'Tlw0', detail: 'exit=1\nexpired' }), 'LIGHT_RELEASE_STOP step=proof web=Tlw0 detail=exit=1 expired')
assert.equal(formatNotice({ phase: 'done', step: 'o6', webBuildId: null }), 'LIGHT_RELEASE_DONE step=o6 web=unknown')

console.log('light release guard: PASS')
