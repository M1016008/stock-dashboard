// 軽い配置の道具（設計書 light-deploy-design-20261221.md の 4・5・7 章。12/22 のオーナーの答え: 案 A・O6 はする・予約は運用の会話から）。
// 今の道具（classify-release-diff・create-release-runtime-bundle・release:sma-manifest・rehearse-web-analog-release・
// create-sma-release-preflight-proof・deploy-web-analog-only）を子の処理として呼ぶだけ。今の道具は変えない。
//   --prepare  --candidate= --base= --prior-baseline= --work= --bundles= --live-artifact= --live-runtime= --proof-tool=
//              --release-root= --state-dir= --support-dir= --owc= --web-plist-sha256= --analog-plist-sha256=
//              （本番を替えない。作業の場所と束の場所にだけ書く。最後に準備の記録を書く）
//   --deploy   --approval=<承認ファイル>（本番の Web を候補へ。定期処理は止めない。止めるのは web-health だけ）
//   --rollback --approval=<承認ファイル>（release ディレクトリを base に戻し、準備で作った戻すためのビルドを入れる）
// どこで止まっても、web-health（サイトが応えているときだけ）と O4b のリンク（配置が本番を変えていないときだけ）を戻してから止まる。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SMA_RELEASE_MANIFEST } from '@/lib/release/artifact-manifest'
import {
  LIGHT_RELEASE_PREPARE_KIND, approvalProblems, claimSingleRun, classificationProblems,
  approvalClaimSha256, formatNotice, sha256, stopFileProblem, timeProblems, type LightReleaseApproval,
} from '@/lib/release/light-release-guard'
import { PRODUCTION_AGENT_INVENTORY, WEB_ANALOG_TARGETS } from '@/lib/release/web-analog-only'

export type RunResult = { status: number | null; stdout: string; stderr: string }
export interface LightSys {
  run(file: string, args: readonly string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv }): RunResult
  now(): number
  sleep(ms: number): void
  say(line: string): void
  home: string
  uid: number
}
export const realSys: LightSys = {
  run: (file, args, options = {}) => {
    const r = spawnSync(file, args, { cwd: options.cwd, env: options.env ?? process.env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    return { status: r.status, stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? String(r.error) : ''}` }
  },
  now: () => Date.now(),
  sleep: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) },
  say: (line) => console.log(line),
  home: os.homedir(),
  uid: process.getuid?.() ?? 501,
}

const NODE = '/usr/local/bin/node'
const NPM = '/usr/local/bin/npm'
const GIT = '/usr/bin/git'
const PATH_ENV = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
// 配置の間だけ止めて、最後に戻す処理（設計書 3 の表: web-health だけ）
export const PAUSED_AGENTS = ['com.stockboard.web-health'] as const
// 止めずにおく常駐の処理（12/25 オーナー決定）。条件トリガーの仕事を受けて動き続けるので、いつも running で、配置の前後の比べは
// そのまま通る。止まっていると launchd が配置の間に起こし直しうるので、running になるまで待つ。配置の間に落ちたら、配置は前の版に戻る（安全側）
export const PERSISTENT_AGENTS = ['com.stockboard.trigger-historical-scan'] as const
// 証明と配置（O5）にかかる時間の見込み。間隔で動く処理がこの間に始まらないことを確かめる（案 A）
export const CRITICAL_MINUTES = 8
const HEALTH_URLS = ['http://127.0.0.1:3000/api/health', 'http://127.0.0.1:3105/api/health']
// (H) の代表の画面と API（P3b の (H) の新しい URL。#165 の後は古い /api/us/backtest/dates が無い）
const PAGE_PATHS = ['/api/health', '/api/history/1306?period=1mo', '/stock/1306', '/us/stock/SPY',
  '/api/us/history/SPY?period=1mo', '/api/market-dates?market=us&kind=backtest&horizon=20']
const MIN_INTERNAL_FREE_KIB = 52 * 1024 * 1024 // 7 章の 5（P3a の (A) と同じ 52 GiB）
const MIN_OWC_FREE_KIB = 500 * 1024 * 1024
const MAX_TIME_WAIT = 5000
const WRITER_PATTERN = 'scripts/[r]un-us-ml-job|scripts/[u]pdate-us-latest|scripts/[u]pdate-latest'

type Build = { artifact: string; buildId: string; treeSha256: string; runtime: string; runtimeIdentitySha256: string }
export type PrepareRecord = {
  kind: typeof LIGHT_RELEASE_PREPARE_KIND
  createdAt: string
  candidate: string
  base: string
  priorBaseline: string
  workDir: string
  toolDir: string
  proofToolDir: string
  proofToolCommit: string
  releaseRoot: string
  stateDir: string
  supportDir: string
  owc: string
  plistSha256: { web: string; analog: string }
  classification: { verdict: string; sha256: string; file: string }
  candidateBuild: Build
  rollbackBuild: Build
  checks: { typecheck: 'PASS'; rehearsal: { forward: 'SUCCESS'; back: 'SUCCESS'; fail: 'ROLLED_BACK' } }
}

export class Stop extends Error {
  constructor(readonly step: string, message: string) { super(message) }
}

export function argValue(argv: readonly string[], name: string): string {
  return argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
}

function must(ok: unknown, step: string, message: string): asserts ok {
  if (!ok) throw new Stop(step, message)
}

function runOk(sys: LightSys, step: string, file: string, args: readonly string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv }): string {
  const result = sys.run(file, args, options)
  must(result.status === 0, step, `${path.basename(file)} ${args.slice(0, 3).join(' ')} exit=${result.status} ${result.stderr.trim().split('\n').slice(-2).join(' ')}`)
  return result.stdout
}

const git = (sys: LightSys, dir: string, args: readonly string[]) =>
  runOk(sys, 'git', GIT, args, { cwd: dir, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()

function readBuild(artifact: string, runtime: string): Build {
  const manifest = JSON.parse(fs.readFileSync(path.join(artifact, SMA_RELEASE_MANIFEST), 'utf8')) as { buildId: string; treeSha256: string }
  const runtimeManifest = JSON.parse(fs.readFileSync(path.join(runtime, 'runtime-manifest.json'), 'utf8')) as { hashes: { runtimeIdentitySha256: string } }
  return { artifact, buildId: manifest.buildId, treeSha256: manifest.treeSha256, runtime, runtimeIdentitySha256: runtimeManifest.hashes.runtimeIdentitySha256 }
}

function lastJson(text: string): Record<string, unknown> | null {
  for (const chunk of [text.trim(), ...text.trim().split('\n').reverse()]) {
    try {
      const value = JSON.parse(chunk)
      if (value && typeof value === 'object') return value as Record<string, unknown>
    } catch { /* 次の形 */ }
  }
  return null
}

// ───────────── 準備（4 の 1） ─────────────
export function prepare(sys: LightSys, argv: readonly string[]): PrepareRecord {
  const a = (name: string) => argValue(argv, name)
  const [candidate, base, priorBaseline] = [a('candidate'), a('base'), a('prior-baseline')]
  for (const sha of [candidate, base, priorBaseline]) must(/^[0-9a-f]{40}$/.test(sha), 'args', '--candidate/--base/--prior-baseline must be 40-hex')
  const paths = ['work', 'bundles', 'live-artifact', 'live-runtime', 'proof-tool', 'release-root', 'state-dir', 'support-dir', 'owc'].map(a)
  must(paths.every((value) => path.isAbsolute(value) && path.resolve(value) === value), 'args', 'paths must be normalized absolute paths')
  const [work, bundles, liveArtifact, liveRuntime, proofToolDir, releaseRoot, stateDir, supportDir, owc] = paths
  const plistSha256 = { web: a('web-plist-sha256'), analog: a('analog-plist-sha256') }
  must(/^[0-9a-f]{64}$/.test(plistSha256.web) && /^[0-9a-f]{64}$/.test(plistSha256.analog), 'args', 'plist sha256 must be 64-hex')
  must(!fs.existsSync(work), 'args', `work dir already exists: ${work}`)
  const repo = git(sys, process.cwd(), ['rev-parse', '--show-toplevel'])
  const env = { ...process.env, PATH: PATH_ENV }
  fs.mkdirSync(work)
  const toolDir = path.join(work, `build-${candidate.slice(0, 7)}`)
  const baseDir = path.join(work, `base-${base.slice(0, 7)}`)
  for (const [dir, commit] of [[toolDir, candidate], [baseDir, base]]) {
    git(sys, work, ['clone', '-q', repo, dir])
    git(sys, dir, ['checkout', '-q', '--detach', commit])
    fs.symlinkSync(path.join(liveRuntime, 'node_modules'), path.join(dir, 'node_modules'))
  }
  // 判定（2）。FULL なら止める
  const classificationText = runOk(sys, 'classify', NODE, ['--import', 'tsx', 'scripts/classify-release-diff.ts', '--base', base, '--candidate', candidate, '--repo', toolDir], { cwd: toolDir, env })
  const classificationFile = path.join(work, 'classification.json')
  fs.writeFileSync(classificationFile, classificationText, { flag: 'wx' })
  const verdict = String(lastJson(classificationText)?.verdict ?? '')
  must(verdict === 'LIGHT', 'classify', `classification is ${verdict || 'unknown'} (see ${classificationFile})`)
  // 束（package-lock が同じことは判定の 4 で確かめた）
  const runtime = path.join(bundles, `${candidate.slice(0, 7)}-light-release`)
  runOk(sys, 'bundle', NODE, ['--import', 'tsx', 'scripts/create-release-runtime-bundle.ts', `--commit=${candidate}`, `--baseline=${base}`, `--out=${runtime}`], { cwd: toolDir, env })
  fs.unlinkSync(path.join(toolDir, 'node_modules'))
  fs.symlinkSync(path.join(runtime, 'node_modules'), path.join(toolDir, 'node_modules'))
  // .env.local なしでビルドし（clone には .env.local が無い）、名札を付け、型検査する
  const build = sys.run(NPM, ['run', 'build'], { cwd: toolDir, env: { ...env, NEXT_DIST_DIR: '.next-live' } })
  fs.writeFileSync(path.join(work, 'build.log'), `${build.stdout}\n${build.stderr}`)
  must(build.status === 0, 'build', `npm run build exit=${build.status} (see ${path.join(work, 'build.log')})`)
  git(sys, toolDir, ['checkout', '--', 'tsconfig.json'])
  must(git(sys, toolDir, ['status', '--porcelain']) === '', 'build', 'build clone is not clean after build')
  const candidateArtifact = path.join(work, 'candidate-artifact')
  runOk(sys, 'build', '/bin/cp', ['-Rp', path.join(toolDir, '.next-live'), candidateArtifact])
  runOk(sys, 'manifest', NPM, ['run', '--silent', 'release:sma-manifest', '--', candidateArtifact], { cwd: toolDir, env: { ...env, STOCKBOARD_RELEASE_BASELINE_COMMIT: base } })
  runOk(sys, 'typecheck', path.join(toolDir, 'node_modules', '.bin', 'tsc'), ['--noEmit', '--incremental', 'false', '-p', '.'], { cwd: toolDir, env })
  // 戻すためのビルド: 今の版の写しに、base の名札を付け直す（P3a の rollback-artifact と同じ形）
  const rollbackArtifact = path.join(work, 'rollback-artifact')
  runOk(sys, 'rollback-build', '/bin/cp', ['-Rp', liveArtifact, rollbackArtifact])
  fs.rmSync(path.join(rollbackArtifact, SMA_RELEASE_MANIFEST), { force: true })
  runOk(sys, 'rollback-build', NPM, ['run', '--silent', 'release:sma-manifest', '--', rollbackArtifact], { cwd: baseDir, env: { ...env, STOCKBOARD_RELEASE_BASELINE_COMMIT: base } })
  // 練習（前へ・戻す・失敗）。OWC の作業の場所の中だけ
  const root = path.join(work, 'rehearsal')
  const rehearse = (args: string[]) => {
    const result = sys.run(NODE, ['--import', 'tsx', 'scripts/rehearse-web-analog-release.ts', ...args], { cwd: toolDir, env })
    fs.appendFileSync(path.join(work, 'rehearsal.log'), `== ${args.join(' ')}\n${result.stdout}\n${result.stderr}\n== rc=${result.status}\n`)
    return { ...result, json: lastJson(result.stdout) ?? lastJson(result.stderr) }
  }
  must(rehearse(['prepare', `--root=${root}`, `--baseline=${base}`, `--live-source=${liveArtifact}`, `--runtime=${liveRuntime}`]).status === 0, 'rehearsal', 'rehearsal prepare failed')
  let results: Array<ReturnType<typeof rehearse>> = []
  try {
    must(rehearse(['start', `--root=${root}`]).status === 0, 'rehearsal', 'rehearsal start failed')
    const forwardArgs = [`--artifact=${candidateArtifact}`, `--candidate-runtime=${runtime}`, `--prior-baseline=${priorBaseline}`]
    results = [
      rehearse(['run', `--root=${root}`, '--direction=forward', ...forwardArgs]),
      rehearse(['run', `--root=${root}`, '--direction=back', `--prior-baseline=${priorBaseline}`]),
      rehearse(['run', `--root=${root}`, '--direction=fail', ...forwardArgs]),
    ]
  } finally {
    must(rehearse(['stop', `--root=${root}`]).status === 0, 'rehearsal', 'rehearsal stop failed')
  }
  const [forward, back, fail] = results.map((result) => result.json ?? {})
  must(forward.status === 'SUCCESS' && forward.passed === true, 'rehearsal', `forward ${String(forward.status)}`)
  must(back.status === 'SUCCESS' && back.passed === true, 'rehearsal', `back ${String(back.status)}`)
  const failTx = fail.transaction as { stage?: string } | undefined
  must(fail.passed === true && failTx?.stage === 'ROLLED_BACK' && JSON.stringify(fail.causes) === '["rehearsal_injected_health_failure"]',
    'rehearsal', `fail ${String(fail.status)} ${JSON.stringify(fail.causes)}`)
  const record: PrepareRecord = {
    kind: LIGHT_RELEASE_PREPARE_KIND, createdAt: new Date(sys.now()).toISOString(), candidate, base, priorBaseline, workDir: work, toolDir,
    proofToolDir, proofToolCommit: git(sys, proofToolDir, ['rev-parse', 'HEAD']), releaseRoot, stateDir, supportDir, owc, plistSha256,
    classification: { verdict, sha256: sha256(classificationText), file: classificationFile },
    candidateBuild: readBuild(candidateArtifact, runtime), rollbackBuild: readBuild(rollbackArtifact, liveRuntime),
    checks: { typecheck: 'PASS', rehearsal: { forward: 'SUCCESS', back: 'SUCCESS', fail: 'ROLLED_BACK' } },
  }
  const recordText = `${JSON.stringify(record, null, 2)}\n`
  fs.writeFileSync(path.join(work, 'prepare-record.json'), recordText, { flag: 'wx', mode: 0o444 })
  sys.say(`LIGHT_PREPARE_DONE record=${path.join(work, 'prepare-record.json')} sha256=${sha256(recordText)} classification=${record.classification.sha256}`)
  return record
}

// ───────────── 当日の確かめ ─────────────
type Agent = { label: string; loaded: boolean; running: boolean; definition: Record<string, unknown> }
function readAgents(sys: LightSys): Agent[] {
  return PRODUCTION_AGENT_INVENTORY.filter((label) => !(WEB_ANALOG_TARGETS as readonly string[]).includes(label)).map((label) => {
    const printed = sys.run('/bin/launchctl', ['print', `gui/${sys.uid}/${label}`])
    const plist = path.join(sys.home, 'Library', 'LaunchAgents', `${label}.plist`)
    const json = printed.status === 0 ? sys.run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist]) : null
    const definition = json && json.status === 0 ? JSON.parse(json.stdout) as Record<string, unknown> : {}
    must(printed.status !== 0 || json?.status === 0, 'schedule', `cannot read the definition of ${label}`)
    return { label, loaded: printed.status === 0, running: printed.stdout.match(/\bstate = ([^\n]+)/)?.[1]?.trim() === 'running', definition }
  })
}

const LAUNCHD_DAYS = (weekday: unknown) => (typeof weekday === 'number' ? [weekday % 7] : [0, 1, 2, 3, 4, 5, 6])
const hhmm = (hour: number, minute: number) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`

/** 案 A: 読み込まれている処理の時刻と間隔から、今から配置を始めてよいか。 */
export function scheduleProblems(sys: LightSys, approval: LightReleaseApproval, agents: Agent[], extra: { blackoutDates?: string[] } = {}): string[] {
  const now = sys.now()
  const calendarTimes: Array<{ label: string; days: number[]; time: string }> = []
  const problems: string[] = []
  // 配置の間は止める処理は見ない
  for (const agent of agents.filter((item) => item.loaded && !(PAUSED_AGENTS as readonly string[]).includes(item.label))) {
    if ((PERSISTENT_AGENTS as readonly string[]).includes(agent.label)) { if (!agent.running) problems.push(`${agent.label} is not running`); continue }
    // 動いている処理があれば、終わるまで待つ（配置の道具は、ほかの処理の「動いている・いない」が前後で違うと失敗にする）
    if (agent.running) problems.push(`${agent.label} is running`)
    const calendar = agent.definition.StartCalendarInterval
    for (const entry of (Array.isArray(calendar) ? calendar : calendar ? [calendar] : []) as Array<Record<string, number>>) {
      const hours = typeof entry.Hour === 'number' ? [entry.Hour] : Array.from({ length: 24 }, (_, hour) => hour)
      for (const hour of hours) calendarTimes.push({ label: agent.label, days: LAUNCHD_DAYS(entry.Weekday), time: hhmm(hour, entry.Minute ?? 0) })
    }
    const interval = Number(agent.definition.StartInterval ?? 0) * 1000
    if (!interval || agent.running) continue
    if (interval <= CRITICAL_MINUTES * 60_000) { problems.push(`${agent.label} runs every ${interval / 1000} s (shorter than the deploy)`); continue }
    const log = String(agent.definition.StandardOutPath ?? '')
    must(log && fs.existsSync(log), 'schedule', `cannot see when ${agent.label} last ran (${log || 'no log'})`)
    const last = fs.statSync(log).mtimeMs
    const next = last + Math.max(1, Math.ceil((now - 60_000 - last) / interval)) * interval
    if (next <= now + (CRITICAL_MINUTES + 1) * 60_000) problems.push(`${agent.label} is due at ${new Date(next).toISOString()}`)
  }
  return [...problems, ...timeProblems({ now, approval, calendarTimes, blackoutDates: extra.blackoutDates })]
}

/** 7 章の 5: 配置の前の状態が「いつもどおり」か（書き手・ロック・FAILED_SAFE・配置の記録・空き・TIME_WAIT・release ディレクトリ）。 */
export function stateProblems(sys: LightSys, record: PrepareRecord, expect: { head: string; buildId: string; runtime: string }): string[] {
  const problems: string[] = []
  const rel = record.releaseRoot
  if (git(sys, rel, ['rev-parse', '--show-toplevel']) !== rel) problems.push('release root toplevel')
  if (git(sys, rel, ['rev-parse', 'HEAD']) !== expect.head) problems.push(`release root HEAD is not ${expect.head.slice(0, 7)}`)
  const prev = path.join(rel, '.node_modules-release-prev')
  const status = git(sys, rel, ['status', '--porcelain'])
  if (status !== (fs.existsSync(prev) || isLink(prev) ? '?? .node_modules-release-prev' : '')) problems.push(`release root status [${status}]`)
  if (fs.readFileSync(path.join(rel, '.next-live', 'BUILD_ID'), 'utf8').trim() !== expect.buildId) problems.push(`live BUILD_ID is not ${expect.buildId}`)
  if (fs.readlinkSync(path.join(rel, 'node_modules')) !== path.join(expect.runtime, 'node_modules')) problems.push('live node_modules is not the expected runtime')
  if (fs.existsSync(path.join(record.stateDir, 'sma-release-journal.json'))) problems.push('release journal remains')
  const incidents = path.join(record.supportDir, 'storage-incidents')
  if (fs.existsSync(path.join(incidents, 'FAILED_SAFE'))) problems.push('FAILED_SAFE present')
  if (fs.existsSync(incidents) && fs.readdirSync(incidents).some((name) => name.startsWith('PROBE_UNCERTAIN'))) problems.push('PROBE_UNCERTAIN present')
  for (const lock of ['us-ml-job.lock', 'weekly-optimization.lock']) if (fs.existsSync(path.join(record.supportDir, lock))) problems.push(`lock ${lock}`)
  const writers = sys.run('/usr/bin/pgrep', ['-fl', WRITER_PATTERN])
  if (writers.status === 0 && writers.stdout.split('\n').some((line) => line.trim() && !line.includes('ccd-cli'))) problems.push('writer process running')
  const freeKib = (dir: string) => Number(runOk(sys, 'state', '/bin/df', ['-k', dir]).trim().split('\n')[1]?.trim().split(/\s+/)[3] ?? 0)
  if (!(freeKib(rel) >= MIN_INTERNAL_FREE_KIB)) problems.push('internal free < 52 GiB')
  if (!(freeKib(record.owc) >= MIN_OWC_FREE_KIB)) problems.push('OWC free < 500 GiB')
  const timeWait = runOk(sys, 'state', '/usr/sbin/netstat', ['-an', '-p', 'tcp']).split('\n').filter((line) => /\bTIME_WAIT\b/.test(line)).length
  if (timeWait >= MAX_TIME_WAIT) problems.push(`TIME_WAIT ${timeWait}`)
  // 止めて戻す処理が読み込まれていること（読み込まれていなければ、戻さないまま DONE になる）
  for (const label of PAUSED_AGENTS) if (sys.run('/bin/launchctl', ['print', `gui/${sys.uid}/${label}`]).status !== 0) problems.push(`${label} is not loaded`)
  // 入れる版と戻す版のビルドが準備のときのままか（名札まで。中身は証明の道具が確かめる）。戻す道を配置の前に確かめておく
  for (const build of [record.candidateBuild, record.rollbackBuild]) {
    try { if (JSON.stringify(readBuild(build.artifact, build.runtime)) !== JSON.stringify(build)) problems.push(`${build.artifact} changed since prepare`) } catch { problems.push(`${build.artifact} is missing`) }
  }
  return problems
}

function isLink(file: string): boolean {
  try { return fs.lstatSync(file).isSymbolicLink() } catch { return false }
}

function healthCodes(sys: LightSys): string[] {
  return HEALTH_URLS.map((url) => sys.run('/usr/bin/curl', ['-s', '--connect-timeout', '3', '--max-time', '10', '-o', '/dev/null', '-w', '%{http_code}', url]).stdout.trim())
}
const siteUp = (sys: LightSys) => healthCodes(sys).every((code) => code === '200')

// ───────────── 当日（4 の 2・5 の --rollback） ─────────────
export function release(sys: LightSys, argv: readonly string[]): 'DONE' {
  const action = argv.includes('--rollback') ? 'rollback' : 'deploy'
  const approvalFile = argValue(argv, 'approval')
  must(path.isAbsolute(approvalFile) && fs.existsSync(approvalFile), 'approval', 'no approval file')
  const approvalText = fs.readFileSync(approvalFile, 'utf8')
  const approval = JSON.parse(approvalText) as LightReleaseApproval & { prepareRecordPath?: string }
  const recordPath = String(approval.prepareRecordPath ?? '')
  must(path.isAbsolute(recordPath) && fs.existsSync(recordPath), 'approval', 'prepareRecordPath missing')
  const recordText = fs.readFileSync(recordPath, 'utf8')
  const record = JSON.parse(recordText) as PrepareRecord
  const problems = approvalProblems(approval, { prepareRecordSha256: sha256(recordText), classificationSha256: record.classification.sha256, candidate: record.candidate, base: record.base })
  if (approval.action !== action) problems.push(`approval is for ${approval.action}`)
  const stopFile = path.join(path.dirname(approvalFile), 'STOP_LIGHT_RELEASE')
  must(problems.length === 0, 'approval', problems.join('; '))
  // 当日に動かすのは準備の候補の checkout（toolDir）の道具。準備のときのまま（HEAD が候補・変更なし）であること
  must(git(sys, record.toolDir, ['rev-parse', 'HEAD']) === record.candidate && git(sys, record.toolDir, ['status', '--porcelain']) === '', 'tool-dir', 'tool dir HEAD or status changed since prepare')
  // 4: 当日も判定をもう一度走らせ、準備のときと同じ LIGHT であること
  const today = sys.run(NODE, ['--import', 'tsx', 'scripts/classify-release-diff.ts', '--base', record.base, '--candidate', record.candidate, '--repo', record.toolDir], { cwd: record.toolDir, env: { ...process.env, PATH: PATH_ENV } })
  const classification = classificationProblems(record.classification, { verdict: String(lastJson(today.stdout)?.verdict ?? ''), json: today.stdout })
  must(today.status === 0 && classification.length === 0, 'classify', classification.join('; ') || `exit=${today.status}`)
  // 3: 時刻の窓（案 A）。窓の中で待つのは、承認の窓の終わりまで
  for (;;) {
    const stop = stopFileProblem(stopFile)
    must(!stop, 'stop-file', String(stop))
    const waiting = scheduleProblems(sys, approval, readAgents(sys))
    if (waiting.length === 0) break
    must(!waiting.some((item) => /not enough time|expired/.test(item)), 'schedule', waiting.join('; '))
    sys.sleep(60_000)
  }
  const target = action === 'deploy' ? record.candidateBuild : record.rollbackBuild
  const live = action === 'deploy' ? record.rollbackBuild : record.candidateBuild
  // 戻しは、O6 の前に止まった配置（Web は候補、release ディレクトリは base のまま）からも打てる
  const relHead = action === 'rollback' ? git(sys, record.releaseRoot, ['rev-parse', 'HEAD']) : ''
  const headBefore = action === 'deploy' || relHead === record.base ? record.base : record.candidate
  const headAfter = action === 'deploy' ? record.candidate : record.base
  const state = stateProblems(sys, record, { head: headBefore, buildId: live.buildId, runtime: live.runtime })
  must(state.length === 0, 'state', state.join('; '))
  // 確かめの間に置かれたやめる印・時刻の窓でも止まる（claim の直前にもう一度。待たない）
  const last = [stopFileProblem(stopFile), ...scheduleProblems(sys, approval, readAgents(sys))].filter(Boolean)
  must(last.length === 0, 'schedule', `just before the claim: ${last.join('; ')}`)
  // 2: 1 回だけ（ここから先は本番を替える。失敗しても打ち直さない）
  must(claimSingleRun(path.join(record.workDir, 'claims'), approvalClaimSha256(approval), action), 'claim', 'this approval was already used')
  let step = 'o4b'
  const rel = record.releaseRoot
  const prev = path.join(rel, '.node_modules-release-prev')
  let prevTarget: string | null = null
  let paused: string[] = []
  let deployTried = false
  let deployStatus = ''
  let movedToBase = false
  const webBuild = () => { try { return fs.readFileSync(path.join(rel, '.next-live', 'BUILD_ID'), 'utf8').trim() } catch { return null } }
  sys.say(formatNotice({ phase: 'start', step: action, webBuildId: webBuild(), detail: `${live.buildId} -> ${target.buildId}` }))
  try {
    // O4b: 1 つ前の束へのリンクを記録してから外す（束は消さない）
    if (isLink(prev)) {
      prevTarget = fs.readlinkSync(prev)
      fs.writeFileSync(path.join(record.workDir, `prev-link-${action}-${sys.now()}.txt`), `${prevTarget}\n`, { flag: 'wx' })
      fs.unlinkSync(prev)
    }
    if (action === 'rollback' && headBefore !== record.base) {
      // 5 の 1: release ディレクトリを base に戻す（定期処理は止めない。差は定期処理に届かないファイルだけ）
      step = 'checkout-base'
      git(sys, rel, ['checkout', '--detach', record.base])
      movedToBase = true
      must(git(sys, rel, ['rev-parse', 'HEAD']) === record.base && git(sys, rel, ['status', '--porcelain']) === '', step, 'release root is not clean at base')
    }
    step = 'pause'
    for (const label of PAUSED_AGENTS) {
      must(sys.run('/bin/launchctl', ['print', `gui/${sys.uid}/${label}`]).status === 0, step, `${label} is not loaded`)
      runOk(sys, step, '/bin/launchctl', ['bootout', `gui/${sys.uid}/${label}`])
      paused.push(label)
      let gone = false
      for (let i = 0; i < 30 && !gone; i += 1) { gone = sys.run('/bin/launchctl', ['print', `gui/${sys.uid}/${label}`]).status !== 0; if (!gone) sys.sleep(2_000) }
      must(gone, step, `${label} is still loaded 60 s after bootout`)
    }
    step = 'proof'
    must(git(sys, record.proofToolDir, ['rev-parse', 'HEAD']) === record.proofToolCommit && git(sys, record.proofToolDir, ['status', '--porcelain']) === '', step, 'proof tool dir HEAD or status changed')
    const proofOut = path.join(record.workDir, `proof-${action}-${sys.now()}`)
    const proof = lastJson(runOk(sys, step, NODE, ['--import', 'tsx', 'scripts/create-sma-release-preflight-proof.ts', '--write', `--out=${proofOut}`, `--release-root=${rel}`,
      `--artifact=${target.artifact}`, `--runtime=${target.runtime}`, `--baseline=${record.base}`, `--prior-baseline=${record.priorBaseline}`],
    { cwd: record.proofToolDir, env: { ...process.env, PATH: PATH_ENV } }))
    const proofFile = path.join(proofOut, 'sma-release-preflight-proof.json')
    const proofSha = sha256(fs.readFileSync(proofFile))
    must(proof?.status === 'PROOF_WRITTEN' && proof.proofSha256 === proofSha, step, 'proof sha256 mismatch')
    step = 'deploy'
    deployTried = true
    const deploy = sys.run(NODE, ['--import', 'tsx', 'scripts/deploy-web-analog-only.ts', '--execute'], { cwd: record.toolDir, env: {
      ...process.env, PATH: PATH_ENV, STOCKBOARD_WEB_ANALOG_RELEASE_APPROVED: '1', STOCKBOARD_DEPLOY_SKIP_SCHEMA: '1',
      STOCKBOARD_RELEASE_BASELINE_COMMIT: record.base, STOCKBOARD_RELEASE_PRIOR_BASELINE_COMMIT: record.priorBaseline,
      STOCKBOARD_RELEASE_ARTIFACT: target.artifact, STOCKBOARD_RELEASE_RUNTIME: target.runtime,
      STOCKBOARD_PREFLIGHT_PROOF: proofFile, STOCKBOARD_PREFLIGHT_PROOF_SHA256: proofSha,
      STOCKBOARD_RELEASE_ROOT: rel, STOCKBOARD_EXPECTED_RELEASE_ROOT_REALPATH: rel, STOCKBOARD_RELEASE_STATE_DIR: record.stateDir,
      STOCKBOARD_EXPECTED_CANDIDATE_COMMIT: action === 'deploy' ? record.candidate : record.base, STOCKBOARD_EXPECTED_CANDIDATE_BUILD_ID: target.buildId,
      STOCKBOARD_EXPECTED_ARTIFACT_TREE_SHA256: target.treeSha256, STOCKBOARD_EXPECTED_RUNTIME_IDENTITY_SHA256: target.runtimeIdentitySha256,
      STOCKBOARD_EXPECTED_WEB_PLIST_SHA256: record.plistSha256.web, STOCKBOARD_EXPECTED_ANALOG_PLIST_SHA256: record.plistSha256.analog,
    } })
    fs.writeFileSync(path.join(record.workDir, `deploy-${action}-${sys.now()}.out`), `${deploy.stdout}\n----\n${deploy.stderr}`)
    deployStatus = String((lastJson(deploy.stdout) ?? lastJson(deploy.stderr))?.status ?? 'UNKNOWN')
    must(deploy.status === 0 && deployStatus === 'SUCCESS', step, `deploy ${deployStatus}`)
    // (H): 新しい版が応えること
    step = 'check'
    must(webBuild() === target.buildId && fs.readlinkSync(path.join(rel, 'node_modules')) === path.join(target.runtime, 'node_modules'), step, 'live build or runtime is not the target')
    let up = false
    for (let i = 0; i < 3 && !up; i += 1) { up = siteUp(sys); if (!up && i < 2) sys.sleep(20_000) }
    must(up, step, 'SITE_DOWN')
    const bad = PAGE_PATHS.filter((page) => sys.run('/usr/bin/curl', ['-s', '--connect-timeout', '3', '--max-time', '60', '-o', '/dev/null', '-w', '%{http_code}', `http://127.0.0.1:3000${page}`]).stdout.trim() !== '200')
    must(bad.length === 0, step, `PAGE_NG ${bad.join(' ')}`)
    // (H2): 5 分の見張り。2 回応えなければ SITE_DOWN（手当てはしない。7 章の 6）
    step = 'watch'
    let misses = 0
    for (let i = 0; i < 15; i += 1) {
      if (!siteUp(sys)) misses += 1
      must(misses < 2, step, 'SITE_DOWN (2 misses in the 5-minute watch)')
      if (i < 14) sys.sleep(20_000)
    }
    // O6: release ディレクトリを Web の版にそろえる（定期処理は止めない）
    step = 'o6'
    if (action === 'deploy') git(sys, rel, ['checkout', '--detach', record.candidate])
    must(git(sys, rel, ['rev-parse', 'HEAD']) === headAfter && git(sys, rel, ['status', '--porcelain']) === '?? .node_modules-release-prev', step, 'release root after O6')
    step = 'resume'
    for (const label of paused) runOk(sys, step, '/bin/launchctl', ['bootstrap', `gui/${sys.uid}`, path.join(sys.home, 'Library', 'LaunchAgents', `${label}.plist`)])
    paused = []
    must(siteUp(sys), step, 'health after resume')
    sys.say(formatNotice({ phase: 'done', step: action, webBuildId: webBuild(), detail: `release=${headAfter.slice(0, 7)} misses=${misses}` }))
    return 'DONE'
  } catch (error) {
    const notes: string[] = [error instanceof Error ? error.message : String(error)]
    const attempt = (label: string, body: () => void) => {
      try { body() } catch (cleanupError) { notes.push(`${label} failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`) }
    }
    // O4b を戻すのは、配置が本番を変えていないときだけ（P3a の O4b-R と同じ条件）
    const untouched = !deployTried || (deployStatus === 'PRECHECK_FAILED' && webBuild() === live.buildId && !isLink(prev))
    if (untouched && movedToBase) attempt('release root back to candidate', () => {
      if (git(sys, rel, ['rev-parse', 'HEAD']) !== record.base) return
      git(sys, rel, ['checkout', '--detach', record.candidate])
      notes.push('release root back to candidate')
    })
    if (prevTarget && untouched && !isLink(prev) && !fs.existsSync(prev)) attempt('o4b restore', () => { fs.symlinkSync(prevTarget!, prev); notes.push('o4b restored') })
    if (paused.length > 0) {
      // 配置の道具が HOLD・配置の記録が残る形なら何もしない（P3a の O5 の「HOLD は何も打たずに相談」）。サイトが落ちていても戻さない
      const hold = deployStatus === 'HOLD' || fs.existsSync(path.join(record.stateDir, 'sma-release-journal.json'))
      if (!hold && siteUp(sys)) {
        for (const label of paused) notes.push(`${label} ${sys.run('/bin/launchctl', ['bootstrap', `gui/${sys.uid}`, path.join(sys.home, 'Library', 'LaunchAgents', `${label}.plist`)]).status === 0 ? 'resumed' : 'NOT resumed'}`)
      } else notes.push(`${hold ? 'deploy HOLD' : 'site down'}: ${paused.join(',')} left stopped`)
    }
    sys.say(formatNotice({ phase: 'stop', step: error instanceof Stop ? error.step : step, webBuildId: webBuild(), detail: notes.join('; ') }))
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { noticed: true })
  }
}

export function main(sys: LightSys, argv: readonly string[]): number {
  try {
    if (argv.includes('--prepare')) prepare(sys, argv)
    else if (argv.includes('--deploy') || argv.includes('--rollback')) release(sys, argv)
    else { console.error('usage: release-web-light.ts --prepare … | --deploy --approval=<file> | --rollback --approval=<file>'); return 2 }
    return 0
  } catch (error) {
    // 本番を替える段の失敗は release() が知らせた。それより前（準備・承認・判定・時刻・状態）の失敗は、本番を何も替えていない
    if (!(error as { noticed?: boolean }).noticed) {
      const message = error instanceof Error ? error.message : String(error)
      sys.say(formatNotice({ phase: 'stop', step: error instanceof Stop ? error.step : 'error', webBuildId: null, detail: `${message}${argv.includes('--prepare') ? '' : ' (production unchanged)'}` }))
    }
    return 1
  }
}

if (require.main === module) process.exitCode = main(realSys, process.argv.slice(2))
