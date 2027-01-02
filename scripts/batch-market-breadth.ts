// マーケットの推移の図の表 market_breadth_daily を作る（設計 05-market-trend-design.md、オーナー 1/2 Q1・Q2「はい」）。
//
//   毎日の分（既定）: 直近 10 日を画面と同じ読み出しで数え直し、違う日だけ書く。過去分が済むまでは何もしない。
//   過去分（--backfill）: 直近 MARKET_BREADTH_SESSIONS 営業日（既定 250＝1 年）を書く。流す日はオーナーの別の承認。
//   --market JP（既定）・US。米国株は scripts/update-us-latest.ts の 2 年足の段の後に 1 段で動く（T2）。
//
// 日次（scripts/refresh-after-ohlcv.ts）では 6 ステージの分布の後に 1 段で動く。失敗しても後の段は止めない。
// MARKET_BREADTH_SKIP_LOCK=1 は日次（日本株・米国株）の中から呼ぶとき（その日次のロックの中で動く）。

import { db, ensureReady, execRun } from '@/lib/db/client'
import { batchRuns } from '@/lib/db/schema'
import { acquireExclusiveUpdateLock } from '@/lib/server/update-lock'
import { eq } from 'drizzle-orm'
import {
  MARKET_BREADTH_BACKFILL_SESSIONS,
  MARKET_BREADTH_DDL,
  MARKET_BREADTH_JOB_TYPE,
  MARKET_BREADTH_RECENT_DATES,
  marketBreadthJobType,
} from '@/lib/market-breadth'
import { runMarketBreadthBackfill, runMarketBreadthDaily, type MarketBreadthMarket } from '@/lib/server/market-breadth'

function parseMarket(argv: readonly string[]): MarketBreadthMarket {
  const index = argv.indexOf('--market')
  const value = index >= 0 ? argv[index + 1] : 'JP'
  if (value !== 'JP' && value !== 'US') throw new Error(`market breadth: unsupported market ${value ?? '(none)'}`)
  return value
}

const bounded = (raw: string | undefined, fallback: number, max: number) =>
  Math.max(1, Math.min(max, Math.floor(Number(raw ?? fallback)) || fallback))

async function main(): Promise<void> {
  await ensureReady()
  const backfill = process.argv.includes('--backfill')
  const market = parseMarket(process.argv)
  const skipLock = !backfill && process.env.MARKET_BREADTH_SKIP_LOCK === '1'
  const lock = skipLock ? null : await acquireExclusiveUpdateLock(MARKET_BREADTH_JOB_TYPE)
  if (!skipLock && !lock) throw new Error('market breadth deferred: another update writer is active')
  let timer: NodeJS.Timeout | undefined
  // ロックを取った後はすべて try の中（表を作る文・開始の行が失敗してもロックを外す。Codex T1〜T3 2 周目）
  try {
    // 本番は SKIP_SCHEMA_ENSURE=1 で migrate が動かないので、表は過去分がここで作る（ロックの中で。毎日の分は過去分が済むまで表に触れない）
    if (backfill) for (const statement of MARKET_BREADTH_DDL) await execRun(statement)
    const jobType = marketBreadthJobType(backfill ? 'backfill' : 'daily', market)
    const startedAt = Date.now()
    const [run] = await db.insert(batchRuns).values({ jobType, startedAt: new Date(), status: 'running' }).returning({ id: batchRuns.id })
    const markFailed = (message: string) => db.update(batchRuns).set({
      finishedAt: new Date(), status: 'failed', failed: 1, errorSummary: message,
    }).where(eq(batchRuns.id, run.id))
    // 毎日の分は時間の上限を持つ（日次の後の段を待たせない。既定 20 分）。超えたら失敗と記録し、ロックを外してから止める。
    // 書いた日はそれぞれ 1 日分そろった行なので、途中で止めても 1 行の中は混ざらない
    const limitMinutes = Number(process.env.MARKET_BREADTH_MAX_MINUTES ?? (backfill ? 0 : 20))
    if (limitMinutes > 0) {
      timer = setTimeout(() => {
        const message = `stopped after ${limitMinutes} minutes (MARKET_BREADTH_MAX_MINUTES)`
        console.error(`market breadth (${market}): ${message}`)
        // 後始末が返らない・失敗するときも 30 秒で止める（unref しない：待つ間に 0 で終わらせない）。DB の待ちで
        // この中が動けない時は、日次の親が 25 分で止める（ロックは期限で外れる。Codex T1〜T3 2 周目の直しの確かめ）
        setTimeout(() => process.exit(3), 30_000)
        void markFailed(message).catch(() => undefined).finally(() => {
          void (lock?.release() ?? Promise.resolve()).catch(() => undefined).finally(() => process.exit(3))
        })
      }, limitMinutes * 60_000)
      timer.unref()
    }
    try {
      const onDate = async () => { await lock?.heartbeat() }
      const result = backfill
        ? await runMarketBreadthBackfill(market, bounded(process.env.MARKET_BREADTH_SESSIONS, MARKET_BREADTH_BACKFILL_SESSIONS, 2_500), onDate)
        : await runMarketBreadthDaily(market, bounded(process.env.MARKET_BREADTH_RECENT_DATES, MARKET_BREADTH_RECENT_DATES, 60), onDate)
      console.log(`market breadth (${market}${backfill ? ', backfill' : ''}): ${result.status}, ${result.dates} dates, `
        + `rewrote ${result.changed} (${Math.round((Date.now() - startedAt) / 1000)} s)`)
      // 過去分は数えた日の数を total_tickers に残す（画面はこの数より古い行を読まない。Codex T1〜T3 2 周目）
      await db.update(batchRuns).set({
        finishedAt: new Date(), status: 'success', totalTickers: result.dates, succeeded: result.changed, rowsInserted: result.changed, errorSummary: null,
      }).where(eq(batchRuns.id, run.id))
    } catch (error) {
      await markFailed(error instanceof Error ? error.message : String(error))
      throw error
    }
  } finally {
    clearTimeout(timer)
    await lock?.release()
  }
}

main().catch((error) => {
  console.error('Fatal:', error)
  process.exit(1)
})
