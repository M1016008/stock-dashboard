// app/market/page.tsx
// マーケット（計画 05-market-plan の M1 骨組み）。日本株は「今日の市場」の箱（見本 05-market-v2、M3）→ 市場の6ステージ → 今日の動き → 準備中の 1 行。
// 米国株は M4 で同じ箱に替える（今は M1 の欄のまま）。
// 日本株の今日の数（M2）は getMarketTodayCached（同じ日は 10 分持つ）。今ある表と読み出しで出せる値だけを出し、ほかは「—」と理由（オーナー 1/1）。新しい表・定期処理・新しい API は作らない。
// 市場は ?area=us（「今日」・/explore と同じ）。ナビにはまだ足さない（「今日」の /today と同じ進め方）。
// ステージが変わった銘柄の一覧は「今日」に任せ、ここには行き先だけを置く（計画 05 の 2 章、案 A）。

import type { Metadata } from 'next'
import { MarketHero, MarketPendingLine, type MarketHeroData } from '@/components/market/MarketHero'
import { MarketJpMovers, MarketJpStageChanges, MarketJpTopCodes } from '@/components/market/MarketJpToday'
import { MarketLinkLine, MarketPending, MarketSection } from '@/components/market/MarketSection'
import { formatCount } from '@/components/today/today-format'
import { MarketUsBreadth, MarketUsIndices, MarketUsMovers, MarketUsStageBand } from '@/components/market/MarketUsBlocks'
import { ViewTabs } from '@/components/ui/ViewTabs'
import { JP_MARKET_PENDING, jpHeroMaRows, marketIndexTile, type MarketIndexTile } from '@/lib/market-hero'
import { MARKET_DIVERGENCE_NOTE, MARKET_PENDING, marketHref, parseMarketArea, type MarketArea } from '@/lib/market-page'
import { marketCompareReasons, type MarketTodayBody, type MarketTodayResult } from '@/lib/market-today'
import { loadJpIndexTiles, MARKET_JP_INDICES } from '@/lib/server/market-indices'
import { getMarketTodayCached } from '@/lib/server/market-today'
import { loadUsDailyCloseReport, type UsDailyCloseReport } from '@/lib/server/us-daily-close-report'
import { formatTodayDate } from '@/lib/today-status'

export const metadata: Metadata = {
  title: 'マーケット — StockBoard',
  description: '市場全体の 6 ステージ・指数・値上がり値下がり・今日の動きを 1 画面で見る',
}

export const dynamic = 'force-dynamic'

type SearchParams = Record<string, string | string[] | undefined>
type JpTodayLoad = MarketTodayResult | { status: 'failed' }
type UsLoad = { status: 'ok'; report: UsDailyCloseReport } | { status: 'failed' }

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

function JpMarket({ today, indices }: { today: JpTodayLoad; indices: MarketIndexTile[] }) {
  const body = today.status === 'ok' ? today : null
  const todayMissing = today.status === 'failed' ? '今日の数が読めなかった' : 'その日の値がまだ無い'
  return (
    <>
      {body ? <MarketHero data={jpHeroData(body, indices)} /> : <MarketPending label="今日の市場" reason={todayMissing} />}
      <MarketSection id="market-stages" title="市場の6ステージ" note="上昇＝ステージ 1、下降＝ステージ 4">
        {body && <MarketJpStageChanges body={body} />}
        {body && <MarketJpTopCodes body={body} />}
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

/** 日本株の箱の値。6 ステージの数は今日の数と同じ行（daily_snapshots）から数える（分布の作り置きの作り直しを待たない） */
function jpHeroData(body: MarketTodayBody, indices: MarketIndexTile[]): MarketHeroData {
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
    universeNote: `数えた ${formatCount(body.universe)} 銘柄（除いた ${formatCount(body.excluded)}：ETF・REIT など、6 ステージの分布と同じ）`,
  }
}

async function loadJpIndices(asOf: string | null): Promise<MarketIndexTile[]> {
  try {
    return await loadJpIndexTiles(asOf)
  } catch (error) {
    console.error('[market] JP indices read failed', error)
    return MARKET_JP_INDICES.map((index) => marketIndexTile(index.code, index.label, []))
  }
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
  const today = await loadJpToday()
  const indices = await loadJpIndices(today.status === 'ok' ? today.date : null)
  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      {/* 上の日は今日の数の日（daily_snapshots）。指数は、その日までのいちばん新しい値（違う日なら指数の箱に書く） */}
      <Toolbar area={area} valueDate={today.status === 'ok' ? today.date : null} />
      <JpMarket today={today} indices={indices} />
    </div>
  )
}
