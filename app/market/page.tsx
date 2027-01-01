// app/market/page.tsx
// マーケット（計画 05-market-plan の M1 骨組み）。日本株は「今日の市場」の箱（見本 05-market-v2、M3）→ 市場の6ステージ → 今日の動き → 準備中の 1 行。
// 米国株も同じ箱（M4）。数え方は日本株と同じで、読み出しは lib/server/market-us-today.ts（株だけ、補正後の終値）。
// 日本株の今日の数（M2）は getMarketTodayCached（同じ日は 10 分持つ）。今ある表と読み出しで出せる値だけを出し、ほかは「—」と理由（オーナー 1/1）。新しい表・定期処理・新しい API は作らない。
// 市場は ?area=us（「今日」・/explore と同じ）。ナビにはまだ足さない（「今日」の /today と同じ進め方）。
// ステージが変わった銘柄の一覧は「今日」に任せ、ここには行き先だけを置く（計画 05 の 2 章、案 A）。

import type { Metadata } from 'next'
import { MarketHero, MarketPendingLine, type MarketHeroData } from '@/components/market/MarketHero'
import { MarketJpMovers, MarketStageChanges, MarketTopCodes } from '@/components/market/MarketJpToday'
import { MarketLinkLine, MarketPending, MarketSection } from '@/components/market/MarketSection'
import { formatCount } from '@/components/today/today-format'
import { MarketUsMovers } from '@/components/market/MarketUsBlocks'
import { ViewTabs } from '@/components/ui/ViewTabs'
import { JP_MARKET_PENDING, jpHeroMaRows, marketIndexTile, US_MARKET_PENDING, type MarketIndexTile } from '@/lib/market-hero'
import { marketHref, parseMarketArea, type MarketArea } from '@/lib/market-page'
import { marketCompareReasons, type MarketTodayBody, type MarketTodayResult } from '@/lib/market-today'
import { loadJpIndexTiles, loadUsIndexTiles, MARKET_JP_INDICES, MARKET_US_INDICES } from '@/lib/server/market-indices'
import { getMarketTodayCached } from '@/lib/server/market-today'
import { getUsMarketTodayCached } from '@/lib/server/market-us-today'
import { loadUsDailyCloseReport, type UsDailyCloseReport } from '@/lib/server/us-daily-close-report'
import { formatTodayDate } from '@/lib/today-status'

export const metadata: Metadata = {
  title: 'マーケット — StockBoard',
  description: '市場全体の 6 ステージ・指数・値上がり値下がり・今日の動きを 1 画面で見る',
}

export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>
type TodayLoad = MarketTodayResult | { status: 'failed' }
type UsLoad = { status: 'ok'; report: UsDailyCloseReport } | { status: 'failed' }

async function loadJpToday(): Promise<TodayLoad> {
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

function JpMarket({ today, indices }: { today: TodayLoad; indices: MarketIndexTile[] }) {
  const body = today.status === 'ok' ? today : null
  const todayMissing = today.status === 'failed' ? '今日の数が読めなかった' : 'その日の値がまだ無い'
  return (
    <>
      {body ? (
        <MarketHero data={heroData(body, indices, `数えた ${formatCount(body.universe)} 銘柄（除いた ${formatCount(body.excluded)}：ETF・REIT など、6 ステージの分布と同じ）`)} />
      ) : (
        <MarketPending label="今日の市場" reason={todayMissing} />
      )}
      <MarketSection id="market-stages" title="市場の6ステージ" note="上昇＝ステージ 1、下降＝ステージ 4">
        {body && <MarketStageChanges body={body} />}
        {body && <MarketTopCodes body={body} />}
        <MarketLinkLine href="/today">ステージが変わった銘柄は「今日」で見る</MarketLinkLine>
      </MarketSection>
      <MarketSection id="market-movers" title="今日の動き">
        {/* 上位 5 は今日の数と同じ読み出しから出す（スクリーナーの作り直しを呼ばない。オーナー 1/1） */}
        {body ? <MarketJpMovers body={body} /> : <MarketPending label="値上がり率・値下がり率の上位" reason={todayMissing} />}
        <div className="flex flex-wrap gap-x-4">
          <MarketLinkLine href="/sectors?view=structure">業種の構造の画面</MarketLinkLine>
          <MarketLinkLine href="/mtf-close-calendar">MTF 終値カレンダー</MarketLinkLine>
        </div>
      </MarketSection>
      <MarketPendingLine items={JP_MARKET_PENDING} />
    </>
  )
}

/** 箱の値。6 ステージの数は今日の数と同じ行（daily_snapshots・米国株は market_daily_snapshots）から数える（分布の作り置きを待たない） */
function heroData(body: MarketTodayBody, indices: MarketIndexTile[], universeNote: string): MarketHeroData {
  // 比べられない所は「—」と理由を出す（前の営業日が丸ごと無い・前の営業日の終値が無い。オーナー 1/1）
  const { lineReason: previousReason, breadthReason } = marketCompareReasons(body)
  return {
    date: body.date,
    indices,
    breadth: breadthReason ? null : body.breadth,
    previousReason,
    breadthReason,
    highsLows: body.highsLows.counted > 0 ? body.highsLows : null,
    stageAxes: body.stageAxes,
    weekDate: body.weekDate,
    aboveMa: jpHeroMaRows(body),
    baseDate: body.baseDate,
    universeNote,
  }
}

async function loadIndices(area: MarketArea, asOf: string | null): Promise<MarketIndexTile[]> {
  try {
    return await (area === 'US' ? loadUsIndexTiles(asOf) : loadJpIndexTiles(asOf))
  } catch (error) {
    console.error(`[market] ${area} indices read failed`, error)
    return (area === 'US' ? MARKET_US_INDICES : MARKET_JP_INDICES).map((index) => marketIndexTile(index.code, index.label, []))
  }
}

async function loadUsToday(): Promise<TodayLoad> {
  try {
    return await getUsMarketTodayCached({ date: null })
  } catch (error) {
    console.error('[market] US today counts read failed', error)
    return { status: 'failed' }
  }
}

function UsMarket({ load, today, indices }: { load: UsLoad; today: TodayLoad; indices: MarketIndexTile[] }) {
  const body = today.status === 'ok' ? today : null
  const report = load.status === 'ok' && load.report.status === 'ready' ? load.report : null
  const todayMissing = today.status === 'failed' ? '今日の数が読めなかった' : 'その日の値がまだ無い'
  const missing = load.status === 'failed' ? '日々の値が読めなかった' : 'その日の値がまだ無い'
  return (
    <>
      {body ? (
        <MarketHero data={heroData(body, indices, `数えた ${formatCount(body.universe)} 銘柄（株だけ。除いた ${formatCount(body.excluded)}：ETF・投信など、「今日」と同じ）`)} />
      ) : (
        <MarketPending label="今日の市場" reason={todayMissing} />
      )}
      <MarketSection id="market-stages" title="市場の6ステージ" note="上昇＝ステージ 1、下降＝ステージ 4">
        {body && <MarketStageChanges body={body} />}
        {body && <MarketTopCodes body={body} />}
        <MarketLinkLine href="/today?area=us">ステージが変わった銘柄は「今日」で見る</MarketLinkLine>
      </MarketSection>
      <MarketSection id="market-movers" title="今日の動き">
        {report ? <MarketUsMovers report={report} /> : <MarketPending label="値上がり率・値下がり率" reason={missing} />}
        <MarketLinkLine href="/us/mtf-close-calendar">MTF 終値カレンダー</MarketLinkLine>
      </MarketSection>
      <MarketPendingLine items={US_MARKET_PENDING} />
    </>
  )
}

export default async function MarketPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const area = parseMarketArea((await searchParams).area)
  if (area === 'US') {
    const [load, today] = await Promise.all([loadUs(), loadUsToday()])
    // 指数は株価の日（SPY の日）まで。箱の日（6 ステージの日）と違えば指数の箱に指数の日を書く
    const indices = await loadIndices('US', load.status === 'ok' ? load.report.asOfDate : null)
    return (
      <div className="flex w-full min-w-0 flex-col gap-4">
        <Toolbar area={area} valueDate={today.status === 'ok' ? today.date : null} />
        <UsMarket load={load} today={today} indices={indices} />
      </div>
    )
  }
  const today = await loadJpToday()
  const indices = await loadIndices('JP', today.status === 'ok' ? today.date : null)
  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      {/* 上の日は今日の数の日（daily_snapshots）。指数は、その日までのいちばん新しい値（違う日なら指数の箱に書く） */}
      <Toolbar area={area} valueDate={today.status === 'ok' ? today.date : null} />
      <JpMarket today={today} indices={indices} />
    </div>
  )
}
