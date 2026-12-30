// 統合スクリーナーで、確定したデータの無い過去の日を選んだときの答え（/api/integrated-screener）。
// 12/25 の開発の点検で、英語の中身の文が画面にそのまま赤く出て、API は 500 だった。
// DB は run-isolated-runtime.ts test が作る一時の DB だけを使う。本番の DB は開かない。
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import { assertIsolatedRuntimeEnvironment } from '@/lib/runtime/isolation'

// 試験は daily_snapshots を書いて消すので、隔離の試験環境（package.json の形）でだけ動く。
assert.equal(assertIsolatedRuntimeEnvironment(), 'test')

async function main() {
  const { ensureReady, execRun } = await import('@/lib/db/client')
  const { POST } = await import('@/app/api/integrated-screener/route')
  const { HistoricalScreeningUnavailableError, buildScreeningServingDate } = await import('@/lib/server/integrated-screener-serving')
  await ensureReady()
  await execRun("INSERT INTO daily_snapshots(ticker, date, computed_at) VALUES ('1000', '2099-01-04', 400)")

  // 中の関数は、前と同じ英語の文で拒む（backfill-integrated-screener.ts と test:search-performance が読む）
  await assert.rejects(() => buildScreeningServingDate('2025-01-02'), (error: unknown) => {
    assert.ok(error instanceof HistoricalScreeningUnavailableError)
    assert.equal(error.asOf, '2025-01-02')
    assert.match(error.message, /certified point-in-time generation/)
    return true
  })

  const logged: unknown[][] = []
  const originalError = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  let response: Response
  try {
    response = await POST(new NextRequest('http://local.test/api/integrated-screener', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asOf: '2025-01-02', conditions: [] }),
    }))
  } finally {
    console.error = originalError
  }
  assert.equal(response.status, 404)
  const body = await response.json() as Record<string, unknown>
  assert.equal(body.error, 'historical_screening_unavailable')
  assert.equal(body.asOf, '2025-01-02')
  assert.match(String(body.message), /^基準日 2025-01-02 の検索結果はありません。/)
  assert.doesNotMatch(String(body.message), /[A-Za-z]{4,}/, 'the message on the screen is Japanese only')
  assert.equal(logged.length, 0, 'a past date without data is not a server error')

  // 基準日の後ろに余計な文字があっても、返すのは日付だけ（Codex #192 R1）
  console.error = (...args: unknown[]) => { logged.push(args) }
  try {
    response = await POST(new NextRequest('http://local.test/api/integrated-screener', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asOf: '2025-01-02<b>x</b>', conditions: [] }),
    }))
  } finally {
    console.error = originalError
  }
  assert.equal(response.status, 404)
  const trimmed = await response.json() as Record<string, unknown>
  assert.equal(trimmed.asOf, '2025-01-02')
  assert.doesNotMatch(String(trimmed.message), /</)
  assert.equal(logged.length, 0)

  // ほかの失敗は今までどおり 500 と記録（表を消して、最新の日を読めなくする）
  await execRun('DELETE FROM daily_snapshots')
  console.error = (...args: unknown[]) => { logged.push(args) }
  try {
    response = await POST(new NextRequest('http://local.test/api/integrated-screener', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asOf: '2025-01-02', conditions: [] }),
    }))
  } finally {
    console.error = originalError
  }
  assert.equal(response.status, 500)
  assert.equal(logged.length, 1)

  // 画面は API の message をそのまま出す
  const screen = readFileSync('components/screener/IntegratedScreener.tsx', 'utf8')
  // 失敗したら前の検索の行と件数を消してから文を出す（Codex #192 R1）
  assert.match(screen, /fetch\('\/api\/integrated-screener'[\s\S]*?if \(!result\.ok\) throw new Error\(payload\.message \?\? '統合スクリーナーの取得に失敗しました。'\)[\s\S]{0,120}\.catch\(\(cause\) => \{\s*if \(\(cause as Error\)\.name === 'AbortError'\) return[\s\S]{0,120}setResponse\(null\)\s*setError\(/)
  assert.match(screen, /\{loading \|\| !response \? '—' : response\.total\.toLocaleString\('ja-JP'\)\}/)

  console.log('integrated screener past date: PASS')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
