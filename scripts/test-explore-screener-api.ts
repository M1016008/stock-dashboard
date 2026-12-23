// 「条件で絞る」の API 1 本（/api/screener?area=jp|us|commodity）と、市場をまたぐ 6 ステージの絞り込みの確かめ。
// 米国株の行の一致は test-us-screener-full-universe.ts（5,001 銘柄の合成データ）で見る。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'

const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockboard-explore-screener-'))
Object.assign(process.env, {
  NODE_ENV: 'test',
  EXTERNAL_STORAGE_REQUIRED: 'false',
  USE_LOCAL_DB: '1',
  STOCKBOARD_DB_PATH: path.join(runtimeDir, 'stockboard.db'),
  SERVING_CACHE_DB_PATH: path.join(runtimeDir, 'serving-cache.db'),
  STOCK_DATA_INCIDENT_DIR: path.join(runtimeDir, 'incidents'),
  US_ANALYTICS_DB_PATH: path.join(runtimeDir, 'missing-us-analytics.db'),
})

async function main() {
  const { parseStageAxisFilter, matchesStageAxisFilter } = await import('@/lib/server/screener/filters')
  const filter = parseStageAxisFilter(new URLSearchParams('daily_a=3,1,3,7,x&weekly_b=6&monthly_a='))
  assert.deepEqual(filter, { daily_a: [1, 3], weekly_b: [6] }, 'stages 1–6 only, deduplicated and sorted')
  const stages: Record<string, number | null> = { daily_a: 3, daily_b: 2, weekly_a: null, weekly_b: 6, monthly_a: 1, monthly_b: 1 }
  assert.equal(matchesStageAxisFilter((axis) => stages[axis], filter), true, 'OR within an axis, AND across axes')
  assert.equal(matchesStageAxisFilter((axis) => stages[axis], { ...filter, weekly_a: [1] }), false, 'a missing stage never matches')
  assert.equal(matchesStageAxisFilter(() => null, {}), true, 'no filter keeps every row')

  const { GET } = await import('@/app/api/screener/route')
  const commodityRoute = await import('@/app/api/commodities/screener/route')
  const call = async (handler: (request: NextRequest) => Promise<Response>, url: string) => {
    const response = await handler(new NextRequest(`http://local.test${url}`))
    return { status: response.status, data: await response.json() as Record<string, any> }
  }

  const unknown = await call(GET, '/api/screener?area=fx')
  assert.equal(unknown.status, 400, 'an unknown area is rejected, not shown as Japan')
  const jp = await call(GET, '/api/screener?market=JP')
  const jpByArea = await call(GET, '/api/screener?area=jp&market=JP')
  assert.equal(jp.status, 200)
  assert.deepEqual(jpByArea.data, jp.data, 'area=jp is the Japan screen unchanged')
  assert.ok(Array.isArray(jp.data.results), 'the Japan screen keeps its response shape')

  const commodity = await call(GET, '/api/screener?area=commodity&limit=5&market=JP')
  const commodityOld = await call(commodityRoute.GET, '/api/commodities/screener?limit=5&market=JP')
  assert.equal(commodity.status, 200)
  assert.deepEqual(commodity.data, commodityOld.data, 'the old commodity path returns the same body')
  assert.equal(commodity.data.params.market, 'JP', 'market stays the commodity listing filter')
  assert.ok(commodity.data.rows.length > 0)
  const staged = await call(GET, '/api/screener?area=commodity&daily_a=1')
  assert.deepEqual(staged.data.params.stages, { daily_a: [1] })
  assert.deepEqual(staged.data.rows, [], 'commodities without a stage drop out of a stage filter')

  const read = (file: string) => fs.readFileSync(file, 'utf8')
  assert.match(read('app/us/screener/UsScreenerClient.tsx'), /fetch\(`\/api\/screener\?area=us&\$\{params\}`/)
  assert.match(read('app/api/us/screener/route.ts'), /return usScreenerResponse\(new URL\(request\.url\)\.searchParams\)/)
  assert.match(read('app/api/commodities/screener/route.ts'), /return commodityScreenerResponse\(new URL\(request\.url\)\.searchParams\)/)
  assert.match(read('scripts/audit-us-route-states-browser.ts'), /blockedPath: '\/api\/screener\?area=us'/)

  console.log('explore screener API tests: ok')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  fs.rmSync(runtimeDir, { recursive: true, force: true })
})
