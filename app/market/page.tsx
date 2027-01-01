// app/market/page.tsx
// マーケット（計画 05-market-plan の M1 骨組み）。欄は 概況 → 市場の6ステージ → 業種の6ステージ → ブレッドス → 今日の動き。
// 日本株の今日の数（M2）は getMarketTodayCached（同じ日は 10 分持つ）。今ある表と読み出しで出せる値だけを出し、ほかは「—」と理由（オーナー 1/1）。新しい表・定期処理・新しい API は作らない。
// 市場は ?area=us（「今日」・/explore と同じ）。ナビにはまだ足さない（「今日」の /today と同じ進め方）。
// ステージが変わった銘柄の一覧は「今日」に任せ、ここには行き先だけを置く（計画 05 の 2 章、案 A）。

import type { Metadata } from 'next'
import { MarketJpAboveMa, MarketJpMovers, MarketJpTodayCounts, MarketJpTopCodes } from '@/components/market/MarketJpToday'
import { MarketLinkLine, MarketPending, MarketSection } from '@/components/market/MarketSection'
import { MarketStageAxes } from '@/components/market/MarketStageAxes'
import { MarketUsBreadth, MarketUsIndices, MarketUsMovers, MarketUsStageBand } from '@/components/market/MarketUsBlocks'
import { ViewTabs } from '@/components/ui/ViewTabs'
import { MARKET_DIVERGENCE_NOTE, MARKET_PENDING, marketHref, parseMarketArea, stageDistributionUnavailableText, type MarketArea } from '@/lib/market-page'
import type { MarketTodayResult } from '@/lib/market-today'
import { getMarketTodayCached } from '@/lib/server/market-today'
import { getStageDistributionSnapshot, type StageDistributionSnapshot } from '@/lib/server/stage-distribution'
import { loadUsDailyCloseReport, type UsDailyCloseReport } from '@/lib/server/us-daily-close-report'
import { formatTodayDate } from '@/lib/today-status'

export const metadata: Metadata = {
  title: 'マーケット — StockBoard',
  description: '市場全体の 6 ステージ・指数・値上がり値下がり・今日の動きを 1 画面で見る',
}

export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>
type JpLoad = StageDistributionSnapshot | { status: 'failed' }
type JpTodayLoad = MarketTodayResult | { status: 'failed' }
type UsLoad = { status: 'ok'; report: UsDailyCloseReport } | { status: 'failed' }

async function loadJp(): Promise<JpLoad> {
  try {
    return await getStageDistributionSnapshot({ market: 'JP', date: null })
  } catch (error) {
    console.error('[market] JP stage distribution read failed', error)
    return { status: 'failed' }
  }
}

async function loadJpToday(): Promise<JpTodayLoad> {
  try {
    return await getMarketTodayCached({ date: null })
  } catch (error) {
    console.error('[market] JP today counts read failed', error)
    return { status: 'failed' }
  }
}

async function loadUs(): Promise<UsLoad> {
  try {
    return { status: 'ok', report: await loadUsDailyCloseReport(null) }
  } catch (error) {
    console.error('[market] US daily close read failed', error)
    return { status: 'failed' }
  }
}

function Toolbar({ area, valueDate }: { area: MarketArea; valueDate: string | null }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <h1 className="m-0 text-lg font-bold text-[var(--color-text-primary)]">マーケット</h1>
      <ViewTabs
        label="市場"
        current={area}
        items={[
          { key: 'JP', label: '日本株', href: marketHref('JP') },
          { key: 'US', label: '米国株', href: marketHref('US') },
        ]}
      />
      <span className="text-sm text-[var(--color-text-primary)]">
        取引日 <b className="text-[15px] tabular-nums">{valueDate ? formatTodayDate(valueDate) : '—'}</b> の値
        {area === 'US' && <span className="text-[11px] text-[var(--color-text-tertiary)]">（米国の日付）</span>}
      </span>
      <span className="text-[11px] text-[var(--color-text-tertiary)]">対象 全体</span>
    </div>
  )
}

function JpMarket({ load, today }: { load: JpLoad; today: JpTodayLoad }) {
  const body = today.status === 'ok' ? today : null
  const todayMissing = today.status === 'failed' ? '今日の数が読めなかった' : 'その日の値がまだ無い'
  return (
    <>
      <MarketSection id="market-overview" title="概況">
        <MarketPending label="日経平均" reason={MARKET_PENDING.nikkei} />
        <MarketPending label="TOPIX・グロース250" reason={MARKET_PENDING.jpIndices} />
        {body ? <MarketJpTodayCounts body={body} /> : <MarketPending label="値上がり・値下がり・新高値・ステージの改善" reason={todayMissing} />}
        <MarketLinkLine href="/today">ステージが変わった銘柄は「今日」で見る</MarketLinkLine>
      </MarketSection>
      <MarketSection id="market-stages" title="市場の6ステージ" note="上昇＝ステージ 1、下降＝ステージ 4">
        {load.status === 'ok' ? (
          <MarketStageAxes snapshot={load} />
        ) : (
          <MarketPending label="6 本の線の今日の値" reason={stageDistributionUnavailableText(load)} />
        )}
        {body && <MarketJpTopCodes body={body} />}
        <MarketPending label="2 本の線の推移" reason={MARKET_PENDING.jpStageTrend} />
      </MarketSection>
      <MarketSection id="market-industries" title="業種の6ステージ">
        <MarketPending label="業種ごとの強弱" reason={MARKET_PENDING.industries} />
        <MarketLinkLine href="/sectors?view=structure">今の業種の構造の画面で見る</MarketLinkLine>
      </MarketSection>
      <MarketSection id="market-breadth" title="ブレッドス" note={MARKET_DIVERGENCE_NOTE}>
        {body ? <MarketJpAboveMa body={body} /> : <MarketPending label="移動平均線より上の割合" reason={todayMissing} />}
        <MarketPending label="割合と騰落ラインの推移" reason={MARKET_PENDING.breadthTrend} />
      </MarketSection>
      <MarketSection id="market-movers" title="今日の動き">
        {/* 上位 5 は今日の数と同じ読み出しから出す（スクリーナーの作り直しを呼ばない。オーナー 1/1） */}
        {body ? <MarketJpMovers body={body} /> : <MarketPending label="値上がり率・値下がり率の上位" reason={todayMissing} />}
        <MarketLinkLine href="/mtf-close-calendar">MTF 終値カレンダー</MarketLinkLine>
      </MarketSection>
    </>
  )
}

function UsMarket({ load }: { load: UsLoad }) {
  const loaded = load.status === 'ok' ? load.report : null
  const report = loaded?.status === 'ready' ? loaded : null
  // 指数は個別の銘柄と別に読む。銘柄の行が空（empty）でも、値のある指数は出す（Codex M1 1 周目）
  const indices = loaded && loaded.benchmarks.some((row) => row.price != null) ? loaded : null
  const missing = load.status === 'failed' ? '日々の値が読めなかった' : 'その日の値がまだ無い'
  return (
    <>
      <MarketSection id="market-overview" title="概況">
        {indices ? <MarketUsIndices report={indices} /> : <MarketPending label="指数" reason={missing} />}
        {report ? <MarketUsBreadth report={report} /> : <MarketPending label="値上がり・値下がり" reason={missing} />}
        <MarketLinkLine href="/today?area=us">ステージが変わった銘柄は「今日」で見る</MarketLinkLine>
      </MarketSection>
      <MarketSection id="market-stages" title="市場の6ステージ" note="日足A だけ">
        {report ? <MarketUsStageBand report={report} /> : <MarketPending label="日足A の内訳" reason={missing} />}
        <MarketPending label="6 本の線と推移" reason={MARKET_PENDING.usStageTrend} />
      </MarketSection>
      <MarketSection id="market-industries" title="業種の6ステージ">
        <MarketPending label="業種ごとの強弱" reason={MARKET_PENDING.usIndustries} />
      </MarketSection>
      <MarketSection id="market-breadth" title="ブレッドス" note={MARKET_DIVERGENCE_NOTE}>
        <MarketPending label="移動平均線より上の割合" reason={MARKET_PENDING.usBreadth} />
        <MarketPending label="割合と騰落ラインの推移" reason={MARKET_PENDING.breadthTrend} />
      </MarketSection>
      <MarketSection id="market-movers" title="今日の動き">
        {report ? <MarketUsMovers report={report} /> : <MarketPending label="値上がり率・値下がり率" reason={missing} />}
        <MarketLinkLine href="/us/mtf-close-calendar">MTF 終値カレンダー</MarketLinkLine>
      </MarketSection>
    </>
  )
}

export default async function MarketPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const area = parseMarketArea((await searchParams).area)
  if (area === 'US') {
    const load = await loadUs()
    const valueDate = load.status === 'ok' ? load.report.asOfDate : null
    return (
      <div className="flex w-full min-w-0 flex-col gap-4">
        <Toolbar area={area} valueDate={valueDate} />
        <UsMarket load={load} />
      </div>
    )
  }
  const [load, today] = await Promise.all([loadJp(), loadJpToday()])
  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      {/* 上の日は今日の数の日（daily_snapshots）。6 ステージの分布の表は自分の日を書く（Codex M2 1 周目） */}
      <Toolbar area={area} valueDate={today.status === 'ok' ? today.date : load.status === 'ok' ? load.date : null} />
      <JpMarket load={load} today={today} />
    </div>
  )
}
