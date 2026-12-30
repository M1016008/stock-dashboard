// 「軽い配置」の道具（scripts/release-web-light.ts）の安全の決まり（設計書 light-deploy-design-20261221.md の 4 章の承認ファイルと、
// 7 章の予約で打つときの決まり）。本番には触らない形の関数だけを置き、道具と試験の両方から使う。
//   1. 承認ファイルが無ければ動かない。承認は候補・base・準備の記録・判定の結果・時刻の窓・期限・回数（1）に結ぶ。
//   2. 1 回だけ。動いた印を残し、2 回目は動かない（失敗しても打ち直さない）。
//   3. 時刻の窓は、定期処理の時間を除いた中だけ（日本株の日次・米国株の取り込みと ML・ML の学習・db-maintenance と
//      earnings-refresh の前後 15 分・週次の Backup の日・ほかに渡された時間）。時刻は日本の時刻（+09:00、夏時間なし）。
//   4. LIGHT のときだけ。当日の判定が準備のときと同じでなければ止まる。
//   8. やめる印のファイルがあれば動かない。

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const LIGHT_RELEASE_APPROVAL_KIND = 'stockboard-light-release-approval-v1'
export const LIGHT_RELEASE_PREPARE_KIND = 'stockboard-light-release-prepare-v1'
// 配置にかかる時間の見込み（証明 1〜2 分、配置 2〜3 分、見張り 5 分、O6 と確かめ）。窓の残りがこれより短ければ始めない。
export const LIGHT_RELEASE_NEEDED_MINUTES = 20

export type LightReleaseApproval = {
  kind: typeof LIGHT_RELEASE_APPROVAL_KIND
  action: 'deploy' | 'rollback'
  candidate: string
  base: string
  prepareRecordSha256: string
  classificationSha256: string
  window: { start: string; end: string }
  expiresAt: string
  maxRuns: 1
}

export type Blackout = { label: string; days: readonly number[]; start: string; end: string } // days: 0=日 … 6=土（日本の時刻）

// 7 章の 3 の決まった時間（installer のコードの既定値。本番の値は道具が当日に launchctl から読んで calendarTimes で足す）
export const FIXED_BLACKOUTS: readonly Blackout[] = [
  { label: 'JP daily update', days: [1, 2, 3, 4, 5], start: '16:30', end: '18:20' },
  { label: 'JP daily update (21:10)', days: [1, 2, 3, 4, 5], start: '21:00', end: '21:55' },
  { label: 'US update and ML', days: [2, 3, 4, 5, 6], start: '06:30', end: '13:10' },
  { label: 'ML learning', days: [1, 2, 3, 4, 5], start: '22:30', end: '24:00' },
]
export const CALENDAR_MARGIN_MINUTES = 15

const HEX40 = /^[0-9a-f]{40}$/
const HEX64 = /^[0-9a-f]{64}$/
const JST_OFFSET_MS = 9 * 60 * 60 * 1000

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

function parseTime(value: string, label: string): number {
  // 時差の無い時刻は、その Mac の時刻の取り方で意味が変わるので認めない
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) throw new Error(`${label} must carry a time zone: ${value}`)
  const time = Date.parse(value)
  if (!Number.isFinite(time)) throw new Error(`${label} is not a time: ${value}`)
  return time
}

/** 承認ファイルの形と、準備の記録・判定の結果との結び付きを確かめる。合わなければ理由を返す（何もしない）。 */
export function approvalProblems(
  approval: unknown,
  actual: { prepareRecordSha256: string; classificationSha256: string; candidate: string; base: string },
): string[] {
  const problems: string[] = []
  const value = approval as Partial<LightReleaseApproval> | null
  if (!value || typeof value !== 'object') return ['approval is not an object']
  if (value.kind !== LIGHT_RELEASE_APPROVAL_KIND) problems.push('approval kind')
  if (value.action !== 'deploy' && value.action !== 'rollback') problems.push('approval action')
  if (!HEX40.test(value.candidate ?? '') || value.candidate !== actual.candidate) problems.push('candidate commit')
  if (!HEX40.test(value.base ?? '') || value.base !== actual.base) problems.push('base commit')
  if (!HEX64.test(value.prepareRecordSha256 ?? '') || value.prepareRecordSha256 !== actual.prepareRecordSha256) problems.push('prepare record sha256')
  if (!HEX64.test(value.classificationSha256 ?? '') || value.classificationSha256 !== actual.classificationSha256) problems.push('classification sha256')
  if (value.maxRuns !== 1) problems.push('maxRuns must be 1')
  try {
    const start = parseTime(value.window?.start ?? '', 'window.start')
    const end = parseTime(value.window?.end ?? '', 'window.end')
    const expires = parseTime(value.expiresAt ?? '', 'expiresAt')
    if (!(start < end)) problems.push('window.start must be before window.end')
    if (end > expires) problems.push('window.end must not be after expiresAt')
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error))
  }
  return problems
}

function jstParts(time: number): { day: number; minutes: number; date: string } {
  const shifted = new Date(time + JST_OFFSET_MS)
  return { day: shifted.getUTCDay(), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(), date: shifted.toISOString().slice(0, 10) }
}
const toMinutes = (hhmm: string) => {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm)
  if (!match) throw new Error(`not HH:MM: ${hhmm}`)
  return Number(match[1]) * 60 + Number(match[2])
}

export type TimeCheckInput = {
  now: number
  approval: Pick<LightReleaseApproval, 'window' | 'expiresAt'>
  // launchctl から読んだ、時刻を決める処理（db-maintenance・earnings-refresh など）の時刻。日本の時刻の HH:MM と曜日
  calendarTimes?: readonly { label: string; days: readonly number[]; time: string }[]
  blackoutDates?: readonly string[] // 週次の Backup の日など（YYYY-MM-DD、日本の日付）
  extraBlackouts?: readonly Blackout[] // 平日の静かな時間など
  neededMinutes?: number
}

/** 今から配置を始めてよいか。だめなら理由を返す。配置にかかる時間（neededMinutes）の間ずっと、除く時間に当たらないこと。 */
export function timeProblems(input: TimeCheckInput): string[] {
  const problems: string[] = []
  const needed = (input.neededMinutes ?? LIGHT_RELEASE_NEEDED_MINUTES) * 60_000
  const start = parseTime(input.approval.window.start, 'window.start')
  const end = parseTime(input.approval.window.end, 'window.end')
  const expires = parseTime(input.approval.expiresAt, 'expiresAt')
  if (input.now < start) problems.push('before the approved window')
  if (input.now + needed > end) problems.push('not enough time left in the approved window')
  if (input.now >= expires) problems.push('approval expired')
  const blackouts = [...FIXED_BLACKOUTS, ...(input.extraBlackouts ?? []),
    ...(input.calendarTimes ?? []).map((item) => {
      const at = toMinutes(item.time)
      const pad = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
      return { label: `${item.label} ±${CALENDAR_MARGIN_MINUTES} min`, days: item.days, start: pad(Math.max(0, at - CALENDAR_MARGIN_MINUTES)), end: pad(Math.min(24 * 60, at + CALENDAR_MARGIN_MINUTES)) }
    })]
  // 配置にかかる間を 1 分ずつ見る（日をまたぐ場合も、その分の曜日で見る）
  const hit = new Set<string>()
  for (let time = input.now; time <= input.now + needed; time += 60_000) {
    const { day, minutes, date } = jstParts(time)
    if ((input.blackoutDates ?? []).includes(date)) hit.add(`blackout date ${date}`)
    for (const blackout of blackouts) {
      if (blackout.days.includes(day) && minutes >= toMinutes(blackout.start) && minutes < toMinutes(blackout.end)) hit.add(blackout.label)
    }
  }
  return [...problems, ...[...hit].map((label) => `overlaps ${label}`)]
}

/** 当日の判定が、準備のときと同じ LIGHT か。 */
export function classificationProblems(prepared: { verdict: string; sha256: string }, today: { verdict: string; json: string }): string[] {
  const problems: string[] = []
  if (prepared.verdict !== 'LIGHT') problems.push(`prepared classification is ${prepared.verdict}`)
  if (today.verdict !== 'LIGHT') problems.push(`today's classification is ${today.verdict}`)
  if (sha256(today.json) !== prepared.sha256) problems.push("today's classification differs from the prepared one")
  return problems
}

/** やめる印があれば理由を返す。 */
export function stopFileProblem(stopFile: string): string | null {
  return fs.existsSync(stopFile) ? `stop file present: ${stopFile}` : null
}

/** 1 回だけの印の名前。承認の決まった項目と時刻の値から作る。空白・キーの順・時刻の書き方を変えただけでは別の名前にならない（Codex 2 周目）。approvalProblems を通った後に呼ぶ。 */
export function approvalClaimSha256(approval: LightReleaseApproval): string {
  const time = (value: string) => Date.parse(value)
  return sha256(JSON.stringify([approval.kind, approval.action, approval.candidate, approval.base, approval.prepareRecordSha256,
    approval.classificationSha256, time(approval.window.start), time(approval.window.end), time(approval.expiresAt), approval.maxRuns]))
}

/** 1 回だけ動く印を取る（承認の中身の sha256 ごと）。もうあれば null（2 回目は動かない。失敗の後も打ち直さない）。 */
export function claimSingleRun(markerDir: string, approvalSha256: string, note: string): string | null {
  if (!HEX64.test(approvalSha256)) throw new Error('approval sha256 is not 64 hex')
  fs.mkdirSync(markerDir, { recursive: true })
  const marker = path.join(markerDir, `light-release-${approvalSha256}.claimed`)
  try {
    fs.writeFileSync(marker, `${new Date().toISOString()} ${note}\n`, { flag: 'wx' })
    return marker
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null
    throw error
  }
}

/** 7 章の 7 の知らせの形（何をして、どこで止まり、Web は今どちらの版か）。 */
export function formatNotice(notice: { phase: 'start' | 'done' | 'stop'; step: string; webBuildId: string | null; detail?: string }): string {
  const head = { start: 'LIGHT_RELEASE_START', done: 'LIGHT_RELEASE_DONE', stop: 'LIGHT_RELEASE_STOP' }[notice.phase]
  return `${head} step=${notice.step} web=${notice.webBuildId ?? 'unknown'}${notice.detail ? ` detail=${notice.detail.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`
}
