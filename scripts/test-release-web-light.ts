// 軽い配置の道具（scripts/release-web-light.ts）の止まり方と戻り方の試験。本物の git・launchctl・curl・道具は呼ばない（偽物の sys.run）。
// 本番・DB・OWC には触らない（一時フォルダだけ）。偽物の出力の出どころ:
//  - launchctl print: 12/8 の本物の `launchctl print gui/501/com.stockboard.web-health` の写し（運用の会話の weekly-fix/tests/real/）の
//    頭の 5 行と `run interval` の行。state の行だけ差し替える（deploy-web-analog-only.ts:57 と同じく最初の `state = ` を読む）
//  - 練習の 3 つの結果: P3a の本物の練習の出力（12/21 10:14、rehearse-out.txt）の写しから、道具が読む項目だけを残した
//  - 証明・配置の出力: create-sma-release-preflight-proof.ts:303-304、deploy-web-analog-only.ts:389-408 の出力の形
//  - 配置の道具が自分で戻したとき（ROLLED_BACK_UNHEALTHY）の本番の形: lib/release/web-analog-transaction.ts:293-318
//    （Web の版と束のリンクを前に戻す。.node_modules-release-prev は束のリンクへ戻すので、O4b で外した後は残らない）
//  - git・df・netstat・curl・pgrep の出力: 本物の記録の写しは無い（道具が読む列と行だけを、コマンドの出力の形から作った推測）
//  - 処理の間隔・時刻: installer のコードの既定値（data-freshness-guard 900 秒、kabutan-material-news 3600 秒、web-health 60 秒、
//    trigger-historical-scan 300 秒、db-maintenance 12:30・15:28、earnings-refresh 14:08（P3a の手順書の 2.））
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LIGHT_RELEASE_APPROVAL_KIND, sha256 } from '@/lib/release/light-release-guard'
import { main, type LightSys, type PrepareRecord, type RunResult } from './release-web-light'

const CAND = 'c'.repeat(40)
const BASE = 'b'.repeat(40)
const PRIOR = 'a'.repeat(40)
const PROOF_COMMIT = 'd'.repeat(40)
const realPrint = (label: string, state: string, interval: number) => [
  `gui/501/${label} = {`, '\tactive count = 0', `\tpath = /Users/yoshio/Library/LaunchAgents/${label}.plist`, '\ttype = LaunchAgent', `\tstate = ${state}`,
  '', '\tresource coalition = {', '\t\tstate = active', '\t}', `\trun interval = ${interval} seconds`, '}', ''].join('\n')
const REHEARSAL = {
  forward: { step: 'run:forward', passed: true, serversHealthy: true, status: 'SUCCESS', rolledBack: false, candidateBuild: 'z_MW02fD_O4Q3Fl3ZcdX5' },
  back: { step: 'run:back', passed: true, serversHealthy: true, status: 'SUCCESS', rolledBack: false, candidateBuild: 'Tlw0uJTijOerYKifJYx-L' },
  fail: { step: 'run:fail', passed: true, serversHealthy: true, status: 'ROLLED_BACK_OR_FAILED', error: 'web_analog_release_rolled_back_or_held',
    causes: ['rehearsal_injected_health_failure'], transaction: { transactionId: '1797815681801-34399', stage: 'ROLLED_BACK' } },
}

type World = {
  dir: string; now: number; head: string; calls: string[]; notices: string[]; loaded: Set<string>; runningUntil: Record<string, number>
  curlFail: number[]; curlCount: number; classification: string; deployResult: 'SUCCESS' | 'PRECHECK_FAILED' | 'ROLLED_BACK_UNHEALTHY' | 'HOLD'
  rehearsal: typeof REHEARSAL; writer: boolean; logMtime: Record<string, number>
}
const at = (local: string) => Date.parse(`${local}+09:00`)
const isLinkAt = (file: string) => { try { return fs.lstatSync(file).isSymbolicLink() } catch { return false } }

function makeWorld(): World {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-web-light-'))
  for (const sub of ['home/Library/LaunchAgents', 'logs', 'rel/.next-live', 'state', 'support/storage-incidents', 'bundles', 'owc', 'live-runtime/node_modules',
    'cand-runtime/node_modules', 'prior-runtime/node_modules', 'proof-tool', 'approvals']) fs.mkdirSync(path.join(dir, sub), { recursive: true })
  fs.writeFileSync(path.join(dir, 'rel/.next-live/BUILD_ID'), 'LiveBuild')
  fs.symlinkSync(path.join(dir, 'live-runtime/node_modules'), path.join(dir, 'rel/node_modules'))
  fs.symlinkSync(path.join(dir, 'prior-runtime/node_modules'), path.join(dir, 'rel/.node_modules-release-prev'))
  for (const [runtime, identity] of [['live-runtime', 'e'.repeat(64)], ['cand-runtime', 'f'.repeat(64)]]) {
    fs.writeFileSync(path.join(dir, runtime, 'runtime-manifest.json'), JSON.stringify({ hashes: { runtimeIdentitySha256: identity } }))
  }
  return { dir, now: at('2026-12-27T13:00:00'), head: BASE, calls: [], notices: [], loaded: new Set(['com.stockboard.web-health', 'com.stockboard.data-freshness-guard',
    'com.stockboard.kabutan-material-news', 'com.stockboard.db-maintenance', 'com.stockboard.earnings-refresh', 'com.stockboard.update-latest']), runningUntil: {},
  curlFail: [], curlCount: 0, classification: `${JSON.stringify({ tool: 'classify-release-diff', verdict: 'LIGHT', reasons: [] }, null, 2)}\n`,
  deployResult: 'SUCCESS', rehearsal: REHEARSAL, writer: false, logMtime: {} }
}

const DEFINITIONS: Record<string, Record<string, unknown>> = {
  'com.stockboard.web-health': { StartInterval: 60 },
  'com.stockboard.data-freshness-guard': { StartInterval: 900, StandardOutPath: 'data-freshness-guard.log' },
  'com.stockboard.kabutan-material-news': { StartInterval: 3600, StandardOutPath: 'kabutan-material-news.log' },
  'com.stockboard.trigger-historical-scan': { StartInterval: 300, StandardOutPath: 'trigger-historical-scan.log' },
  'com.stockboard.db-maintenance': { StartCalendarInterval: [{ Hour: 12, Minute: 30 }, { Hour: 15, Minute: 28 }] },
  'com.stockboard.earnings-refresh': { StartCalendarInterval: { Hour: 14, Minute: 8 } },
  'com.stockboard.update-latest': { StartCalendarInterval: [1, 2, 3, 4, 5].map((Weekday) => ({ Weekday, Hour: 16, Minute: 40 })) },
}

function makeSys(w: World): LightSys {
  const p = (sub: string) => path.join(w.dir, sub)
  const ok = (stdout = ''): RunResult => ({ status: 0, stdout, stderr: '' })
  const bad = (stderr: string, status = 1, stdout = ''): RunResult => ({ status, stdout, stderr })
  return {
    home: p('home'), uid: 501, now: () => w.now, sleep: (ms) => { w.now += ms }, say: (line) => { w.notices.push(line) },
    run(file, args, options = {}) {
      const name = path.basename(file)
      const joined = `${name} ${args.join(' ')}`
      w.calls.push(joined)
      if (name === 'git') {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return ok(`${options.cwd}\n`)
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return ok(`${options.cwd === p('proof-tool') ? PROOF_COMMIT : options.cwd === p('rel') ? w.head : CAND}\n`)
        if (args[0] === 'status') return ok(options.cwd === p('rel') && fs.existsSync(p('rel/.node_modules-release-prev')) ? '?? .node_modules-release-prev\n' : '')
        if (args[0] === 'checkout' && options.cwd === p('rel')) { w.head = args[2]; return ok() }
        if (args[0] === 'clone') { fs.mkdirSync(args[3], { recursive: true }); return ok() }
        return ok()
      }
      if (name === 'launchctl') {
        const label = args[1].split('/').pop() ?? ''
        if (args[0] === 'print') return w.loaded.has(label) ? ok(realPrint(label, (w.runningUntil[label] ?? 0) > w.now ? 'running' : 'not running', Number(DEFINITIONS[label]?.StartInterval ?? 0))) : bad(`Could not find service "${label}"`, 113)
        if (args[0] === 'bootout') { w.loaded.delete(label); return ok() }
        if (args[0] === 'bootstrap') { w.loaded.add(path.basename(args[2], '.plist')); return ok() }
      }
      if (name === 'plutil') {
        const label = path.basename(args[4], '.plist')
        const definition = { ...DEFINITIONS[label] }
        if (definition.StandardOutPath) {
          const log = p(`logs/${definition.StandardOutPath}`)
          fs.writeFileSync(log, '')
          const mtime = (w.logMtime[label] ?? w.now - 2 * 60_000) / 1000
          fs.utimesSync(log, mtime, mtime)
          definition.StandardOutPath = log
        }
        return ok(JSON.stringify(definition))
      }
      if (name === 'pgrep') return w.writer ? ok('123 node scripts/update-latest.ts\n') : bad('', 1)
      if (name === 'df') return ok('Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 970000000 400000000 600000000 40% /\n')
      if (name === 'netstat') return ok('tcp4 0 0 127.0.0.1.3000 127.0.0.1.50001 TIME_WAIT\n')
      if (name === 'curl') { w.curlCount += 1; return ok(w.curlFail.includes(w.curlCount) ? '000' : '200') }
      if (name === 'cp') { fs.cpSync(args[1], args[2], { recursive: true }); return ok() }
      if (name === 'tsc') return ok()
      if (name === 'npm' && args[0] === 'run' && args[1] === 'build') { fs.mkdirSync(path.join(options.cwd!, '.next-live'), { recursive: true }); fs.writeFileSync(path.join(options.cwd!, '.next-live/BUILD_ID'), 'CandBuild'); return ok() }
      if (name === 'npm' && args.includes('release:sma-manifest')) {
        const artifact = args[args.length - 1]
        const buildId = fs.readFileSync(path.join(artifact, 'BUILD_ID'), 'utf8').trim()
        fs.writeFileSync(path.join(artifact, 'SMA_RELEASE_MANIFEST.json'), JSON.stringify({ buildId, treeSha256: sha256(buildId) }))
        return ok()
      }
      if (name === 'node') {
        const script = args[2]
        if (script === 'scripts/classify-release-diff.ts') return ok(w.classification)
        if (script === 'scripts/create-release-runtime-bundle.ts') {
          const out = args.find((arg) => arg.startsWith('--out='))!.slice(6)
          fs.mkdirSync(path.join(out, 'node_modules'), { recursive: true })
          fs.writeFileSync(path.join(out, 'runtime-manifest.json'), JSON.stringify({ hashes: { runtimeIdentitySha256: 'f'.repeat(64) } }))
          return ok()
        }
        if (script === 'scripts/rehearse-web-analog-release.ts') {
          const direction = args.find((arg) => arg.startsWith('--direction='))?.slice(12) as keyof typeof REHEARSAL | undefined
          return ok(direction ? JSON.stringify(w.rehearsal[direction], null, 2) : '')
        }
        if (script === 'scripts/create-sma-release-preflight-proof.ts') {
          const out = args.find((arg) => arg.startsWith('--out='))!.slice(6)
          fs.mkdirSync(out)
          fs.writeFileSync(path.join(out, 'sma-release-preflight-proof.json'), `{"version":1,"artifact":"${args.find((arg) => arg.startsWith('--artifact='))}"}\n`)
          return ok(JSON.stringify({ status: 'PROOF_WRITTEN', proofSha256: sha256(fs.readFileSync(path.join(out, 'sma-release-preflight-proof.json'))), expiresAt: 'x' }, null, 2))
        }
        if (script === 'scripts/deploy-web-analog-only.ts') {
          const env: Record<string, string | undefined> = options.env ?? {}
          if (w.deployResult === 'PRECHECK_FAILED') return bad(JSON.stringify({ status: 'PRECHECK_FAILED', servicesMayBeSigstopped: false, automaticRetryAllowed: false }, null, 2))
          // 配置の道具は Web を切り替え、出ていく束へ .node_modules-release-prev を作り直す
          const outgoing = fs.readlinkSync(p('rel/node_modules'))
          const outgoingBuild = fs.readFileSync(p('rel/.next-live/BUILD_ID'))
          fs.writeFileSync(p('rel/.next-live/BUILD_ID'), fs.readFileSync(path.join(env.STOCKBOARD_RELEASE_ARTIFACT!, 'BUILD_ID')))
          fs.unlinkSync(p('rel/node_modules'))
          fs.symlinkSync(path.join(env.STOCKBOARD_RELEASE_RUNTIME!, 'node_modules'), p('rel/node_modules'))
          fs.symlinkSync(outgoing, p('rel/.node_modules-release-prev'))
          if (w.deployResult === 'HOLD') {
            fs.writeFileSync(p('state/sma-release-journal.json'), '{}')
            return bad(JSON.stringify({ status: 'HOLD', unresolvedPaths: [p('state/sma-release-journal.json')], automaticRetryAllowed: false }, null, 2))
          }
          if (w.deployResult === 'ROLLED_BACK_UNHEALTHY') {
            fs.writeFileSync(p('rel/.next-live/BUILD_ID'), outgoingBuild)
            fs.unlinkSync(p('rel/node_modules'))
            fs.renameSync(p('rel/.node_modules-release-prev'), p('rel/node_modules'))
            return bad(JSON.stringify({ status: 'ROLLED_BACK_UNHEALTHY', servicesMayBeSigstopped: false }, null, 2))
          }
          return ok(JSON.stringify({ status: 'SUCCESS', candidateBuild: env.STOCKBOARD_EXPECTED_CANDIDATE_BUILD_ID, agentStatePreserved: true, rolledBack: false }))
        }
      }
      return bad(`unexpected call: ${joined}`, 99)
    },
  }
}

// 準備の記録と承認ファイルを置く（準備の段を通した後の形）
function setup(w: World, action: 'deploy' | 'rollback' = 'deploy', window = { start: '2026-12-27T13:00:00+09:00', end: '2026-12-27T15:00:00+09:00' }) {
  const p = (sub: string) => path.join(w.dir, sub)
  const work = p('owc/work')
  fs.mkdirSync(path.join(work, 'build-ccccccc'), { recursive: true })
  for (const [name, id] of [['candidate-artifact', 'CandBuild'], ['rollback-artifact', 'LiveBuild']]) {
    fs.mkdirSync(path.join(work, name), { recursive: true })
    fs.writeFileSync(path.join(work, name, 'BUILD_ID'), id)
    fs.writeFileSync(path.join(work, name, 'SMA_RELEASE_MANIFEST.json'), JSON.stringify({ buildId: id, treeSha256: sha256(id) }))
  }
  const record: PrepareRecord = {
    kind: 'stockboard-light-release-prepare-v1', createdAt: '2026-12-26T09:00:00.000Z', candidate: CAND, base: BASE, priorBaseline: PRIOR, workDir: work,
    toolDir: path.join(work, 'build-ccccccc'), proofToolDir: p('proof-tool'), proofToolCommit: PROOF_COMMIT, releaseRoot: p('rel'), stateDir: p('state'),
    supportDir: p('support'), owc: p('owc'), plistSha256: { web: '1'.repeat(64), analog: '2'.repeat(64) },
    classification: { verdict: 'LIGHT', sha256: sha256(w.classification), file: path.join(work, 'classification.json') },
    candidateBuild: { artifact: path.join(work, 'candidate-artifact'), buildId: 'CandBuild', treeSha256: sha256('CandBuild'), runtime: p('cand-runtime'), runtimeIdentitySha256: 'f'.repeat(64) },
    rollbackBuild: { artifact: path.join(work, 'rollback-artifact'), buildId: 'LiveBuild', treeSha256: sha256('LiveBuild'), runtime: p('live-runtime'), runtimeIdentitySha256: 'e'.repeat(64) },
    checks: { typecheck: 'PASS', rehearsal: { forward: 'SUCCESS', back: 'SUCCESS', fail: 'ROLLED_BACK' } },
  }
  const recordText = `${JSON.stringify(record, null, 2)}\n`
  fs.writeFileSync(path.join(work, 'prepare-record.json'), recordText)
  const approval = { kind: LIGHT_RELEASE_APPROVAL_KIND, action, candidate: CAND, base: BASE, prepareRecordSha256: sha256(recordText),
    classificationSha256: sha256(w.classification), window, expiresAt: window.end, maxRuns: 1, prepareRecordPath: path.join(work, 'prepare-record.json') }
  const file = p(`approvals/${action}.json`)
  fs.writeFileSync(file, JSON.stringify(approval, null, 2))
  return { file, record }
}
const changed = (w: World) => w.calls.filter((call) => /^launchctl (bootout|bootstrap)|^git checkout|deploy-web-analog-only/.test(call))
const results: string[] = []
function scenario(name: string, body: (w: World, sys: LightSys) => void) {
  const w = makeWorld()
  try { body(w, makeSys(w)); results.push(`ok ${name}`) } finally { fs.rmSync(w.dir, { recursive: true, force: true }) }
}

scenario('配置が通る（日曜 13:00、web-health だけ止めて戻す、O4b、O6）', (w, sys) => {
  const { file } = setup(w)
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 0, w.notices.join('\n'))
  assert.equal(w.head, CAND)
  assert.equal(fs.readFileSync(path.join(w.dir, 'rel/.next-live/BUILD_ID'), 'utf8'), 'CandBuild')
  assert.equal(fs.readlinkSync(path.join(w.dir, 'rel/.node_modules-release-prev')), path.join(w.dir, 'live-runtime/node_modules'))
  assert.equal(fs.readFileSync(fs.readdirSync(path.join(w.dir, 'owc/work')).filter((f) => f.startsWith('prev-link-deploy-')).map((f) => path.join(w.dir, 'owc/work', f))[0], 'utf8').trim(), path.join(w.dir, 'prior-runtime/node_modules'))
  assert.deepEqual(changed(w).map((call) => call.split(' ').slice(0, 2).join(' ')), ['launchctl bootout', 'node --import', 'git checkout', 'launchctl bootstrap'])
  const deployCall = w.calls.findIndex((call) => call.includes('deploy-web-analog-only'))
  assert.ok(w.calls.findIndex((call) => call.includes('create-sma-release-preflight-proof')) < deployCall)
  assert.ok(w.loaded.has('com.stockboard.web-health'))
  assert.match(w.notices[0], /^LIGHT_RELEASE_START step=deploy web=LiveBuild/)
  assert.match(w.notices.at(-1)!, /^LIGHT_RELEASE_DONE step=deploy web=CandBuild/)
  // 2: 同じ承認ファイルでもう一度打っても、何も替えない
  const before = changed(w).length
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.equal(changed(w).length, before)
  assert.match(w.notices.at(-1)!, /LIGHT_RELEASE_STOP step=state .*production unchanged/) // HEAD がもう候補なので状態の確かめで止まる
})

scenario('同じ承認の 2 回目は、状態が戻っていても 1 回だけの印で止まる', (w, sys) => {
  const { file } = setup(w)
  w.deployResult = 'PRECHECK_FAILED'
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  w.deployResult = 'SUCCESS'
  const before = changed(w).length
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.equal(changed(w).length, before)
  assert.match(w.notices.at(-1)!, /step=claim .*already used/)
  // 空白・キーの順・時刻の書き方だけを変えた写しでも止まる（Codex 2 周目。前は印の名前がファイルのバイト列の sha256 だった）
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown> & { window: { start: string; end: string } }
  const utc = (value: string) => new Date(Date.parse(value)).toISOString()
  const reshaped = Object.fromEntries(Object.entries({ ...parsed, window: { end: utc(parsed.window.end), start: utc(parsed.window.start) }, expiresAt: utc(parsed.expiresAt as string) }).reverse())
  fs.writeFileSync(file, `${JSON.stringify(reshaped)}\n\n`)
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.equal(changed(w).length, before)
  assert.match(w.notices.at(-1)!, /step=claim .*already used/)
})

scenario('配置が PRECHECK_FAILED: O4b のリンクと web-health を戻して止まる', (w, sys) => {
  const { file } = setup(w)
  w.deployResult = 'PRECHECK_FAILED'
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.equal(fs.readlinkSync(path.join(w.dir, 'rel/.node_modules-release-prev')), path.join(w.dir, 'prior-runtime/node_modules'))
  assert.ok(w.loaded.has('com.stockboard.web-health'))
  assert.equal(w.head, BASE)
  assert.match(w.notices.at(-1)!, /^LIGHT_RELEASE_STOP step=deploy web=LiveBuild .*deploy PRECHECK_FAILED; o4b restored; com.stockboard.web-health resumed/)
})

scenario('配置が自分で戻した（ROLLED_BACK_UNHEALTHY）: O4b は戻さない、サイトが応えれば web-health は戻す', (w, sys) => {
  const { file } = setup(w)
  w.deployResult = 'ROLLED_BACK_UNHEALTHY'
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.doesNotMatch(w.notices.at(-1)!, /o4b restored/)
  assert.match(w.notices.at(-1)!, /^LIGHT_RELEASE_STOP step=deploy web=LiveBuild /)
  assert.equal(w.head, BASE)
  assert.equal(fs.readlinkSync(path.join(w.dir, 'rel/node_modules')), path.join(w.dir, 'live-runtime/node_modules'))
  // 配置の道具が本番を替えた後なので、出ていくリンクが無くても O4b は戻さない（戻すのは、本番が替わっていないときだけ）
  assert.ok(!fs.existsSync(path.join(w.dir, 'rel/.node_modules-release-prev')) && !isLinkAt(path.join(w.dir, 'rel/.node_modules-release-prev')))
})

scenario('戻しで配置の道具が自分で戻した: release ディレクトリは base のまま（候補に戻さない）', (w, sys) => {
  w.head = CAND
  fs.writeFileSync(path.join(w.dir, 'rel/.next-live/BUILD_ID'), 'CandBuild')
  fs.unlinkSync(path.join(w.dir, 'rel/node_modules'))
  fs.symlinkSync(path.join(w.dir, 'cand-runtime/node_modules'), path.join(w.dir, 'rel/node_modules'))
  const { file } = setup(w, 'rollback')
  w.deployResult = 'ROLLED_BACK_UNHEALTHY'
  assert.equal(main(sys, ['--rollback', `--approval=${file}`]), 1)
  assert.equal(w.head, BASE)
  assert.doesNotMatch(w.notices.at(-1)!, /release root back to candidate|o4b restored/)
})

scenario('配置の後の画面の確かめで止まった（PAGE_NG、health は 200）: Web は候補・release は base のまま、--rollback で戻せる（Codex PR189-R1）', (w, sys) => {
  const { file } = setup(w)
  w.curlFail = [4] // (H) の health 2 本の後、画面の 2 本目
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /^LIGHT_RELEASE_STOP step=check web=CandBuild .*PAGE_NG .*web-health resumed/)
  assert.equal(w.head, BASE)
  const { file: back } = setup(w, 'rollback')
  const calls = w.calls.length
  assert.equal(main(sys, ['--rollback', `--approval=${back}`]), 0, w.notices.join('\n'))
  assert.equal(w.head, BASE)
  assert.equal(fs.readFileSync(path.join(w.dir, 'rel/.next-live/BUILD_ID'), 'utf8'), 'LiveBuild')
  assert.ok(!w.calls.slice(calls).some((call) => call.startsWith('git checkout')))
  assert.ok(w.loaded.has('com.stockboard.web-health'))
})

scenario('準備の後に変わったもの・止めて戻す処理が無い・確かめの間のやめる印で、1 回だけの印を取らずに止まる（Codex PR189-R1）', (w, sys) => {
  const { file, record } = setup(w)
  const claims = () => fs.existsSync(path.join(record.workDir, 'claims')) ? fs.readdirSync(path.join(record.workDir, 'claims')).length : 0
  const run = sys.run.bind(sys)
  // 当日の道具の checkout が変わった
  sys.run = (cmd, args, options) => (options?.cwd === record.toolDir && args[0] === 'status' ? { status: 0, stdout: ' M scripts/release-web-light.ts\n', stderr: '' } : run(cmd, args, options))
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /step=tool-dir .*production unchanged/)
  sys.run = run
  // web-health が初めから読み込まれていない
  w.loaded.delete('com.stockboard.web-health')
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /step=state .*com.stockboard.web-health is not loaded.*production unchanged/)
  w.loaded.add('com.stockboard.web-health')
  // 戻すためのビルドが消えた
  const manifest = path.join(record.rollbackBuild.artifact, 'SMA_RELEASE_MANIFEST.json')
  const kept = fs.readFileSync(manifest)
  fs.rmSync(manifest)
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /step=state .*rollback-artifact is missing/)
  fs.writeFileSync(manifest, kept)
  // 状態の確かめ（df）の間にやめる印が置かれた
  sys.run = (cmd, args, options) => { if (path.basename(cmd) === 'df') fs.writeFileSync(path.join(path.dirname(file), 'STOP_LIGHT_RELEASE'), ''); return run(cmd, args, options) }
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /step=schedule .*just before the claim: stop file present/)
  assert.deepEqual(changed(w), [])
  assert.equal(claims(), 0)
})

scenario('配置が HOLD（記録が残る）: 何も戻さず、web-health も止めたまま知らせる', (w, sys) => {
  const { file } = setup(w)
  w.deployResult = 'HOLD'
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.ok(!w.loaded.has('com.stockboard.web-health'))
  assert.match(w.notices.at(-1)!, /step=deploy .*deploy HOLD; deploy HOLD: com.stockboard.web-health left stopped/)
  assert.doesNotMatch(w.notices.at(-1)!, /o4b restored/)
})

scenario('5 分の見張りで 2 回応えない: SITE_DOWN、O6 をせず、サイトが落ちていれば web-health は止めたまま', (w, sys) => {
  const { file } = setup(w)
  // curl: (H) の health 2 本と画面 6 本の後、見張りの 1 回目・2 回目で落ちる。止まった後の確かめも落ちる
  w.curlFail = [10, 12, 13]
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.equal(w.head, BASE)
  assert.ok(!w.loaded.has('com.stockboard.web-health'))
  assert.match(w.notices.at(-1)!, /step=watch .*SITE_DOWN.*site down: com.stockboard.web-health left stopped/)
})

scenario('承認ファイル・当日の判定・やめる印・書き手で、何も替えずに止まる', (w, sys) => {
  const { file } = setup(w)
  const approval = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...approval, candidate: 'e'.repeat(40) }))
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /step=approval .*candidate commit/)
  fs.writeFileSync(file, JSON.stringify(approval))
  assert.equal(main(sys, ['--rollback', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /approval is for deploy/)
  w.classification = w.classification.replace('"reasons": []', '"reasons": [ ]')
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /step=classify .*differs from the prepared one/)
})

scenario('案 A: 15 分ごとの見張りが配置の間に始まりそうなら待ってから進み、窓が足りなければ止まる', (w, sys) => {
  const { file } = setup(w)
  w.logMtime['com.stockboard.data-freshness-guard'] = w.now - 10 * 60_000 // 次は 5 分後 → 配置の 8 分に当たる
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 0, w.notices.join('\n'))
  assert.ok(w.now >= at('2026-12-27T13:05:00'))
  const w2 = makeWorld(); const s2 = makeSys(w2)
  const { file: f2 } = setup(w2, 'deploy', { start: '2026-12-27T13:00:00+09:00', end: '2026-12-27T13:21:00+09:00' })
  w2.logMtime['com.stockboard.data-freshness-guard'] = w2.now - 10 * 60_000
  assert.equal(main(s2, ['--deploy', `--approval=${f2}`]), 1)
  assert.match(w2.notices.at(-1)!, /step=schedule .*not enough time/)
  assert.deepEqual(changed(w2), [])
  fs.rmSync(w2.dir, { recursive: true, force: true })
})

scenario('ほかの処理が動いている間は待ち、終わってから進む', (w, sys) => {
  const { file } = setup(w)
  w.runningUntil['com.stockboard.db-maintenance'] = at('2026-12-27T13:04:30')
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 0, w.notices.join('\n'))
  const firstChange = w.calls.findIndex((call) => call.startsWith('launchctl bootout'))
  assert.ok(firstChange > 0 && w.now > at('2026-12-27T13:04:30'))
})

scenario('常駐の trigger-historical-scan（いつも running）は止めずにおき、配置はそのまま通る（12/25 オーナー決定）', (w, sys) => {
  const { file } = setup(w)
  w.loaded.add('com.stockboard.trigger-historical-scan')
  w.runningUntil['com.stockboard.trigger-historical-scan'] = Number.MAX_SAFE_INTEGER
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 0, w.notices.join('\n'))
  assert.ok(!w.calls.some((call) => /^launchctl boot(out|strap) .*trigger-historical-scan/.test(call)))
  assert.ok(!w.notices.some((line) => /trigger-historical-scan/.test(line)))
})

scenario('常駐の trigger-historical-scan が止まっている間は待つ（配置の間に launchd が起こし直しうるため）', (w, sys) => {
  const { file } = setup(w, 'deploy', { start: '2026-12-27T13:00:00+09:00', end: '2026-12-27T13:30:00+09:00' })
  w.loaded.add('com.stockboard.trigger-historical-scan')
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /step=schedule .*trigger-historical-scan is not running/)
  assert.deepEqual(changed(w), [])
})

scenario('常駐の trigger-historical-scan が 13:03 に起き直したら、そこから進む', (w, sys) => {
  const { file } = setup(w)
  w.loaded.add('com.stockboard.trigger-historical-scan') // 13:00 は止まっている
  const sleep = sys.sleep
  sys.sleep = (ms) => { sleep(ms); if (w.now >= at('2026-12-27T13:03:00')) w.runningUntil['com.stockboard.trigger-historical-scan'] = Number.MAX_SAFE_INTEGER }
  const run = sys.run.bind(sys)
  let firstChangeAt = 0
  sys.run = (file, args, options) => { if (!firstChangeAt && args[0] === 'bootout') firstChangeAt = w.now; return run(file, args, options) }
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 0, w.notices.join('\n'))
  assert.ok(firstChangeAt >= at('2026-12-27T13:03:00'), new Date(firstChangeAt).toISOString())
  assert.ok(!w.calls.some((call) => /^launchctl boot(out|strap) .*trigger-historical-scan/.test(call)))
})

scenario('平日の 14:00 は earnings-refresh（14:08）の前後 15 分に当たるので、窓の終わりまで待って止まる', (w, sys) => {
  w.now = at('2026-12-28T14:00:00')
  const { file } = setup(w, 'deploy', { start: '2026-12-28T14:00:00+09:00', end: '2026-12-28T14:30:00+09:00' })
  assert.equal(main(sys, ['--deploy', `--approval=${file}`]), 1)
  assert.match(w.notices.at(-1)!, /step=schedule .*not enough time/)
})

scenario('戻し（--rollback）: release ディレクトリを base に戻してから、戻すためのビルドを入れる', (w, sys) => {
  // 配置の後の形にする
  w.head = CAND
  fs.writeFileSync(path.join(w.dir, 'rel/.next-live/BUILD_ID'), 'CandBuild')
  fs.unlinkSync(path.join(w.dir, 'rel/node_modules'))
  fs.symlinkSync(path.join(w.dir, 'cand-runtime/node_modules'), path.join(w.dir, 'rel/node_modules'))
  fs.unlinkSync(path.join(w.dir, 'rel/.node_modules-release-prev'))
  fs.symlinkSync(path.join(w.dir, 'live-runtime/node_modules'), path.join(w.dir, 'rel/.node_modules-release-prev'))
  const { file } = setup(w, 'rollback')
  assert.equal(main(sys, ['--rollback', `--approval=${file}`]), 0, w.notices.join('\n'))
  assert.equal(w.head, BASE)
  assert.equal(fs.readFileSync(path.join(w.dir, 'rel/.next-live/BUILD_ID'), 'utf8'), 'LiveBuild')
  const checkout = w.calls.indexOf(`git checkout --detach ${BASE}`)
  assert.ok(checkout >= 0 && checkout < w.calls.findIndex((call) => call.includes('create-sma-release-preflight-proof')))
  assert.ok(w.calls.some((call) => call.includes(`--baseline=${BASE}`) && call.includes('rollback-artifact')))
})

scenario('戻しが PRECHECK_FAILED: release ディレクトリを候補に、リンクを元に戻す', (w, sys) => {
  w.head = CAND
  fs.writeFileSync(path.join(w.dir, 'rel/.next-live/BUILD_ID'), 'CandBuild')
  fs.unlinkSync(path.join(w.dir, 'rel/node_modules'))
  fs.symlinkSync(path.join(w.dir, 'cand-runtime/node_modules'), path.join(w.dir, 'rel/node_modules'))
  const { file } = setup(w, 'rollback')
  w.deployResult = 'PRECHECK_FAILED'
  assert.equal(main(sys, ['--rollback', `--approval=${file}`]), 1)
  assert.equal(w.head, CAND)
  assert.ok(fs.lstatSync(path.join(w.dir, 'rel/.node_modules-release-prev')).isSymbolicLink())
  assert.match(w.notices.at(-1)!, /release root back to candidate; o4b restored/)
})

scenario('準備: 判定・束・ビルド・名札・型検査・戻すためのビルド・練習を通して記録を書く。FULL と練習の失敗は止まる', (w, sys) => {
  const p = (sub: string) => path.join(w.dir, sub)
  fs.mkdirSync(p('live-artifact'))
  fs.writeFileSync(p('live-artifact/BUILD_ID'), 'LiveBuild')
  fs.writeFileSync(p('live-artifact/SMA_RELEASE_MANIFEST.json'), '{}')
  const args = (work: string) => ['--prepare', `--candidate=${CAND}`, `--base=${BASE}`, `--prior-baseline=${PRIOR}`, `--work=${p(work)}`, `--bundles=${p('bundles')}`,
    `--live-artifact=${p('live-artifact')}`, `--live-runtime=${p('live-runtime')}`, `--proof-tool=${p('proof-tool')}`, `--release-root=${p('rel')}`,
    `--state-dir=${p('state')}`, `--support-dir=${p('support')}`, `--owc=${p('owc')}`, `--web-plist-sha256=${'1'.repeat(64)}`, `--analog-plist-sha256=${'2'.repeat(64)}`]
  assert.equal(main(sys, args('owc/prep1')), 0, w.notices.join('\n'))
  const record = JSON.parse(fs.readFileSync(p('owc/prep1/prepare-record.json'), 'utf8')) as PrepareRecord
  assert.equal(record.candidateBuild.buildId, 'CandBuild')
  assert.equal(record.rollbackBuild.buildId, 'LiveBuild')
  assert.equal(record.classification.sha256, sha256(w.classification))
  assert.equal(record.proofToolCommit, PROOF_COMMIT)
  assert.match(w.notices.at(-1)!, /^LIGHT_PREPARE_DONE /)
  assert.ok(w.calls.some((call) => call.startsWith('npm run build')))
  assert.ok(w.calls.filter((call) => call.includes('rehearse-web-analog-release')).at(-1)!.includes(' stop '))
  w.classification = w.classification.replace('"LIGHT"', '"FULL"')
  assert.equal(main(sys, args('owc/prep2')), 1)
  assert.match(w.notices.at(-1)!, /step=classify .*FULL/)
  assert.ok(!w.calls.slice(-3).some((call) => call.includes('create-release-runtime-bundle')))
  w.classification = w.classification.replace('"FULL"', '"LIGHT"')
  w.rehearsal = { ...REHEARSAL, fail: { ...REHEARSAL.fail, causes: ['rehearsal_injected_health_failure', 'other'] } }
  assert.equal(main(sys, args('owc/prep3')), 1)
  assert.match(w.notices.at(-1)!, /step=rehearsal .*fail/)
  assert.ok(!fs.existsSync(p('owc/prep3/prepare-record.json')))
})

console.log(results.join('\n'))
console.log(`release-web-light: PASS (${results.length} scenarios)`)
