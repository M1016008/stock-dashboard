'use client'

// 個別銘柄の最初の画面の「チャート」と「6ステージ」（③ S2、見本 stock-page.dc.html の銘柄の概要の下）。
// 広い画面は左にチャート・右に 6ステージで高さをそろえる。携帯（640 未満）は 6 桁の結論 1 行 → チャート → 6ステージの残り。
// /api/history と /api/stage-history は useStockFirstScreenData で 1 回ずつ読み、上のカード・概要のタブと分け合う（計画書 12 章）。

import { useEffect, useId, useRef, useState } from 'react'
import { CandlestickChart, type ChartTimeScaleLayout } from '@/components/charts/CandlestickChart'
import { DailyStageBand } from '@/components/stock/DailyStageBand'
import type { StageEntry } from '@/components/stock/technical-view'
import { movingAverageColor } from '@/lib/chart-colors'
import { getStageTransitionTone, STAGE_DIRECTION_META, STAGE_LABELS } from '@/lib/hex-stage'
import { STAGE_CHIP_COLORS } from '@/lib/stage-colors'
import { MAX_STAGE_TIMELINE_DISPLAY_COUNTS } from '@/lib/stage-history-window'
import {
  formatMovingAverage,
  currentStageRun,
  formatStageDate,
  recentStageTransitions,
  STAGE_CODE_AXES,
  summarizeStageCode,
  type StageCodeRun,
  type StageCodeTransition,
} from '@/lib/stock-first-screen'
import type { SummaryHistory } from '@/lib/stock-summary'
import { smaAt } from '@/lib/timeframes'

/** 日足の上限（300 件）。帯の 1 年分と、続いた日数を数えるのに使う */
const STAGE_HISTORY_COUNT = MAX_STAGE_TIMELINE_DISPLAY_COUNTS.daily
const MA_LINES = [5, 25, 75]
const CHART_RANGES = [
  { period: '3mo', label: '3か月' },
  { period: '6mo', label: '6か月' },
  { period: '1y', label: '1年' },
] as const
type ChartRange = (typeof CHART_RANGES)[number]['period']
// CandlestickChart の上の空のツールバー（segmented）の下の余白。チャートの高さから引いて枠に収める
const CHART_TOOLBAR_GAP = 8
const STAGES = [1, 2, 3, 4, 5, 6] as const
const LABEL = 'text-[11px] text-[var(--color-text-tertiary)]'

export type FirstScreenStage =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; entries: StageEntry[]; windowFull: boolean }

function readJson(response: Response) {
  return response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))
}

const STAGE_LOADING: FirstScreenStage = { status: 'loading' }

export function useStockFirstScreenData(code: string, analysisDate: string | null, ready: boolean) {
  // 読んだ値は、読んだ銘柄・日付と一緒に持ち、今の銘柄・日付と同じときだけ返す。
  // 切り替えた直後の描画（effect が空にする前）に、前の銘柄・日付の値（過去の日なら後の日の値）を出さない（Codex 12/30）
  const key = `${code}\n${analysisDate ?? ''}`
  const [history, setHistory] = useState<{ key: string; value: SummaryHistory } | null>(null)
  const [historyFailedKey, setHistoryFailedKey] = useState<string | null>(null)
  const [stage, setStage] = useState<{ key: string; value: FirstScreenStage } | null>(null)

  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    const { signal } = controller
    // 前の失敗の印は読み直す前に消す（A で失敗 → B → A に戻ったとき、読み直しの間と成功の後に「読めませんでした」を残さない）
    setHistoryFailedKey(null)
    setStage((current) => (current?.value.status === 'error' ? null : current))
    // チャート（1年まで）と、上のカードの四本値・5/20/60日騰落を 1 回で。過去の日はその日まで。
    // 2 年分を読むのは、1年の表示でも左端から 75日線を引くため（1 年分だと左の約 3.5 か月に線が無い）
    const historyParams = new URLSearchParams({ period: '2y', meta: '1', calendar: '1' })
    if (analysisDate) historyParams.set('asOfDate', analysisDate)
    fetch(`/api/history/${encodeURIComponent(code)}?${historyParams}`, { cache: 'no-store', signal })
      .then(readJson)
      .then((value: SummaryHistory) => { if (!signal.aborted) setHistory({ key, value }) })
      // 読み直しに失敗したら、同じ銘柄・日付の前の値も消して「読めませんでした」を出す（古い値を黙って出し続けない。ステージと同じ。Codex 12/30 2 周目）
      .catch(() => {
        if (signal.aborted) return
        setHistoryFailedKey(key)
        setHistory((current) => (current?.key === key ? null : current))
      })
    // 帯・続いた日数・直前の遷移と、概要のタブの 6ステージ（最新の 1 行）を 1 回で
    const stageParams = new URLSearchParams({ granularity: 'daily', count: String(STAGE_HISTORY_COUNT) })
    if (analysisDate) {
      stageParams.set('startDate', '1900-01-01')
      stageParams.set('endDate', analysisDate)
    }
    fetch(`/api/stage-history/${encodeURIComponent(code)}?${stageParams}`, { cache: 'no-store', signal })
      .then(readJson)
      .then((value: { history?: StageEntry[] } | null) => {
        if (signal.aborted) return
        const entries = Array.isArray(value?.history) ? value.history : []
        setStage({ key, value: { status: 'ready', entries, windowFull: entries.length >= STAGE_HISTORY_COUNT } })
      })
      .catch(() => { if (!signal.aborted) setStage({ key, value: { status: 'error' } }) })
    return () => controller.abort()
  }, [analysisDate, code, key, ready])

  return {
    history: history?.key === key ? history.value : null,
    historyFailed: historyFailedKey === key,
    stage: stage?.key === key ? stage.value : STAGE_LOADING,
  }
}

export function StockChartStagePanels({
  code,
  history,
  historyFailed,
  stage,
  analysisDate,
  onShowAllStages,
}: {
  code: string
  history: SummaryHistory | null
  historyFailed: boolean
  stage: FirstScreenStage
  analysisDate: string | null
  /** 「すべて見る」：チャートのタブのステージの変遷へ */
  onShowAllStages: () => void
}) {
  const entries = stage.status === 'ready' ? stage.entries : []
  const run = stage.status === 'ready' ? currentStageRun(entries, stage.windowFull) : null
  const latestDate = entries.at(-1)?.date ?? null
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-stretch sm:gap-3.5" data-stock-chart-stage>
      {/* 携帯だけ：結論を先に（計画書 11 章） */}
      <section aria-label="6ステージの結論" className="card flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 sm:hidden" data-stage-conclusion>
        <span className="text-[12px] font-bold text-[var(--color-text-primary)]">6ステージ</span>
        {run ? (
          <>
            <StageDigits code={run.code} />
            <RunText run={run} latestDate={latestDate} />
          </>
        ) : <StageStatus stage={stage} analysisDate={analysisDate} />}
      </section>
      <ChartPanel code={code} history={history} historyFailed={historyFailed} entries={entries} analysisDate={analysisDate} />
      <SixStagePanel stage={stage} run={run} latestDate={latestDate} analysisDate={analysisDate} onShowAll={onShowAllStages} />
    </div>
  )
}

function ChartPanel({
  code,
  history,
  historyFailed,
  entries,
  analysisDate,
}: {
  code: string
  history: SummaryHistory | null
  historyFailed: boolean
  entries: StageEntry[]
  analysisDate: string | null
}) {
  const [range, setRange] = useState<ChartRange>('6mo')
  const [layout, setLayout] = useState<ChartTimeScaleLayout | null>(null)
  // 日付を変えたら、新しいチャートが足の位置を知らせるまで帯を描かない（前のチャートの位置で描かない）
  useEffect(() => setLayout(null), [history])
  const plotRef = useRef<HTMLDivElement | null>(null)
  const [plotHeight, setPlotHeight] = useState(0)

  // 右の 6ステージと高さをそろえる：枠の高さ（携帯 240・広い画面 400 以上）を測ってチャートに渡す
  useEffect(() => {
    const element = plotRef.current
    if (!element) return
    const measure = () => setPlotHeight(Math.round(element.clientHeight))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const rows = history?.rows ?? []
  const recentCloses = rows.slice(-20).map((row) => row.close)
  return (
    <section aria-labelledby="first-chart-title" className="card flex min-w-0 flex-col gap-2 px-3 py-3 sm:flex-[999_1_560px] sm:px-4 sm:py-3.5" data-stock-first-chart>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
          <h2 id="first-chart-title" className="m-0 text-[14px] font-bold text-[var(--color-text-primary)]">チャート</h2>
          <span className="rounded-[4px] bg-[var(--color-surface-subtle)] px-[7px] py-px text-[11.5px] text-[var(--color-text-secondary)]">日足</span>
          {MA_LINES.map((period, index) => (
            <span key={period} className="inline-flex items-center gap-1.5 text-[12px] text-[var(--color-text-primary)]" data-ma-legend={period}>
              <span aria-hidden="true" className="h-0.5 w-3.5" style={{ background: movingAverageColor(period, index) }} />
              {period}日 <span className="num">{formatMovingAverage(smaAt(rows, period), recentCloses)}</span>
            </span>
          ))}
        </div>
        <div className="flex gap-1" role="group" aria-label="表示期間">
          {CHART_RANGES.map((option) => (
            <button
              key={option.period}
              type="button"
              aria-pressed={range === option.period}
              onClick={() => setRange(option.period)}
              className={`min-h-11 rounded-[4px] border px-3 text-[12px] font-semibold sm:min-h-8 ${
                range === option.period
                  ? 'border-[var(--color-brand-800)] bg-[var(--color-brand-800)] text-white'
                  : 'border-[var(--color-border-default)] bg-white text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div ref={plotRef} className="relative min-h-[240px] flex-1 sm:min-h-[400px]">
        <div className="absolute inset-0 overflow-hidden">
          {history && plotHeight > 0 ? (
            <CandlestickChart
              ticker={code}
              interval="D"
              historyData={history.rows}
              marketSessions={history.marketSessions}
              marketAsOfDate={history.marketAsOfDate ?? undefined}
              maLines={MA_LINES}
              compact
              toolbarVariant="segmented"
              height={Math.max(0, plotHeight - CHART_TOOLBAR_GAP)}
              initialVisiblePeriod={range}
              analysisDate={analysisDate}
              onTimeScaleLayoutChange={setLayout}
            />
          ) : (
            <p role="status" className="m-0 flex h-full items-center justify-center text-[12px] text-[var(--color-text-tertiary)]">
              {historyFailed ? '値動きを読めませんでした' : 'チャートを読み込み中…'}
            </p>
          )}
        </div>
      </div>

      <DailyStageBand entries={entries.map((entry) => ({ date: entry.date, stage: entry.daily_a_stage }))} layout={history && history.rows.length > 0 ? layout : null} />
      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 pt-0.5 text-[11.5px] text-[var(--color-text-secondary)]" data-stage-band-legend>
        <span className={LABEL}>ステージの帯（日足A）</span>
        {STAGES.map((stage) => (
          <span key={stage} className="inline-flex items-center gap-1">
            <span aria-hidden="true" className="h-3 w-3 rounded-[2px]" style={{ background: STAGE_CHIP_COLORS[stage].bg }} />
            {stage} {STAGE_LABELS[stage]}
          </span>
        ))}
        <span className="inline-flex items-center gap-1">
          <span aria-hidden="true" className="stage-none h-3 w-3 rounded-[2px] border border-[var(--color-border-default)]" />
          斜線＝記録なし・未判定
        </span>
      </div>
    </section>
  )
}

function SixStagePanel({
  stage,
  run,
  latestDate,
  analysisDate,
  onShowAll,
}: {
  stage: FirstScreenStage
  run: StageCodeRun | null
  latestDate: string | null
  analysisDate: string | null
  onShowAll: () => void
}) {
  const [legendOpen, setLegendOpen] = useState(false)
  const legendId = useId()
  const transitions = stage.status === 'ready' ? recentStageTransitions(stage.entries, stage.windowFull) : []
  return (
    // 携帯で 6 桁がまだ無いときは、上の結論の 1 行だけに状態を出す（同じ文を 2 回出さない）
    <section aria-labelledby="first-stage-title" className={`card flex min-w-0 flex-col gap-3 px-3 py-3 sm:flex-[1_1_360px] sm:px-4 sm:py-3.5 ${run ? '' : 'max-sm:hidden'}`} data-stock-first-stage>
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="first-stage-title" className="m-0 text-[14px] font-bold text-[var(--color-text-primary)]">6ステージ</h2>
        {latestDate && <span className={LABEL}>基準日 {analysisDate ? latestDate.replaceAll('-', '/') : formatStageDate(latestDate, latestDate)}</span>}
      </div>
      {!run ? <StageStatus stage={stage} analysisDate={analysisDate} /> : (
        <>
          <div className="flex flex-wrap items-end gap-3" data-stage-current>
            <StageDigitGroups code={run.code} />
            <div className="flex min-w-0 flex-col gap-[3px] sm:ml-1 sm:pb-[18px]">
              <span className="font-mono text-[14px] text-[var(--color-text-primary)] max-sm:hidden">{run.code.replaceAll('-', '—')}</span>
              <span className="text-[12.5px] text-[var(--color-text-primary)]">{summarizeStageCode(run.code)}</span>
              <span className="max-sm:hidden"><RunText run={run} latestDate={latestDate} /></span>
            </div>
          </div>
          <p className={`m-0 ${LABEL}`}>週・月は形成途中の足を含む（暫定）</p>

          <div className="flex items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] pt-1">
            <h3 className="m-0 text-[13px] font-bold text-[var(--color-text-primary)]">直前の遷移</h3>
            <button
              type="button"
              onClick={onShowAll}
              aria-label="6ステージの変遷をすべて見る"
              className="min-h-11 px-1 text-[12px] font-semibold text-[var(--color-brand-700)] underline-offset-2 hover:underline sm:min-h-8"
            >
              すべて見る
            </button>
          </div>
          {transitions.length === 0 ? (
            <p className="m-0 text-[12px] text-[var(--color-text-tertiary)]">読んだ {stage.status === 'ready' ? stage.entries.length : 0} 営業日の中に、6 桁の変化はありません</p>
          ) : (
            <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
              {transitions.map((transition, index) => (
                <TransitionCard key={transition.date} transition={transition} label={index === 0 ? '1つ前' : '2つ前'} latestDate={latestDate} />
              ))}
            </ol>
          )}

          <div className="mt-auto flex flex-col gap-1.5">
            <button
              type="button"
              className="min-h-11 self-start text-[12px] font-semibold text-[var(--color-brand-700)] sm:hidden"
              aria-expanded={legendOpen}
              aria-controls={legendId}
              onClick={() => setLegendOpen((value) => !value)}
            >
              {legendOpen ? '凡例をたたむ' : '凡例を見る'}
            </button>
            <ul id={legendId} className={`${legendOpen ? 'flex' : 'hidden'} m-0 list-none flex-wrap gap-x-2.5 gap-y-1 p-0 sm:flex`}>
              {STAGES.map((value) => (
                <li key={value} className="inline-flex items-center gap-1 text-[11.5px] text-[var(--color-text-secondary)]">
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[2px]" style={{ background: `var(--color-stage-${value}-bg)` }} />
                  {value} {STAGE_LABELS[value]}
                </li>
              ))}
            </ul>
            <p className={`m-0 ${LABEL}`}>数字は 日A 日B｜週A 週B｜月A 月B。—＝未判定。黒枠＝変化した桁。日数は営業日。判定は変化した桁だけで決める</p>
          </div>
        </>
      )}
    </section>
  )
}

// 遷移の札の色：決まり 2.2 と見本（stock-page.dc.html）の 2 組。改善＝赤、悪化＝青、ほかは灰。色は新しく作らず、
// 見本の薄い地と濃い字（stock-page.dc.html:590）に近い、今ある色の名前を使う。
// lib/hex-stage.ts の STAGE_DIRECTION_META の色（緑・黄土色）は使わない。あちらは定期処理も読むので変えない（⑤の読み 12/30）
const TRANSITION_TONE_STYLE = {
  up: { background: 'var(--color-price-up-bg)', color: 'var(--color-price-up-mid)' },
  down: { background: 'var(--color-price-down-bg)', color: 'var(--color-price-down-mid)' },
  neutral: { background: 'var(--color-surface-muted)', color: 'var(--color-text-secondary)' },
  watch: { background: 'var(--color-surface-muted)', color: 'var(--color-text-secondary)' },
} as const

function TransitionCard({ transition, label, latestDate }: { transition: StageCodeTransition; label: string; latestDate: string | null }) {
  return (
    <li className="flex flex-col gap-2 rounded-[6px] border border-[var(--color-border-subtle)] px-3 py-2.5" data-stage-transition>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="text-[12.5px] font-bold text-[var(--color-text-primary)]">{label}</span>
        <span className="num text-[12.5px] text-[var(--color-text-primary)]">{formatStageDate(transition.date, latestDate)}</span>
        {transition.changes.map((change) => {
          // 値の無い桁は「—」（決まり 2.4）と「未判定」。週・月の桁は「（暫定）」（決まり 2.6）
          const undecided = change.from == null || change.to == null
          return (
            <span key={change.axis} className="whitespace-nowrap rounded-[4px] px-[7px] py-0.5 text-[11.5px] font-semibold" style={TRANSITION_TONE_STYLE[getStageTransitionTone(change.direction)]}>
              {change.axis} {change.from ?? '—'}→{change.to ?? '—'} {undecided ? '未判定' : STAGE_DIRECTION_META[change.direction].title}
              {change.axis.startsWith('日') ? '' : '（暫定）'}
            </span>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2.5" role="img" aria-label={`${codeLabel(transition.from)} から ${codeLabel(transition.to)}`}>
        <StageDigits code={transition.from} changed={transition.changed} />
        <svg width="18" height="12" viewBox="0 0 18 12" fill="none" stroke="var(--color-text-tertiary)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M1 6h15M11 1l5 5-5 5" />
        </svg>
        <StageDigits code={transition.to} changed={transition.changed} />
      </div>
      <p className="m-0 text-[12px] text-[var(--color-text-secondary)]">
        前の状態 <span className="num font-semibold">{transition.previousLength}日{transition.previousTruncated ? '以上' : ''}</span>
        {'　→　'}この状態 <span className="num font-semibold">{transition.length}日</span>{transition.current ? '（継続中）' : ''}
      </p>
    </li>
  )
}

function codeLabel(code: string): string {
  return STAGE_CODE_AXES.map((axis, index) => `${axis.label}${code[index] === '-' ? '未判定' : code[index]}`).join(' ')
}

function RunText({ run, latestDate }: { run: StageCodeRun; latestDate: string | null }) {
  return (
    <span className="text-[12px] text-[var(--color-text-secondary)]" data-stage-run>
      {formatStageDate(run.startDate, latestDate)}{run.truncated ? '以前' : ''}から{' '}
      <span className="num font-semibold text-[var(--color-text-primary)]">{run.length}</span>営業日{run.truncated ? '以上' : ''} 継続中
    </span>
  )
}

function StageStatus({ stage, analysisDate }: { stage: FirstScreenStage; analysisDate: string | null }) {
  const text = stage.status === 'loading'
    ? '6ステージを読み込み中…'
    : stage.status === 'error'
      ? '6ステージを読めませんでした'
      : analysisDate ? 'この日までのステージの記録がありません' : 'ステージの記録がありません'
  return <p role="status" className="m-0 text-[12px] text-[var(--color-text-tertiary)]">{text}</p>
}

/** 6 桁を 1 列に（日・週・月の 2 つずつの間を少し空ける）。changed の桁は黒枠 */
export function StageDigits({ code, changed }: { code: string; changed?: boolean[] }) {
  return (
    <span className="inline-flex items-center" role={changed ? undefined : 'img'} aria-label={changed ? undefined : codeLabel(code)} aria-hidden={changed ? true : undefined}>
      {[...code].map((digit, index) => (
        <DigitChip key={index} digit={digit} small outlined={changed?.[index]} className={index === 1 || index === 3 ? 'mr-2' : index === 5 ? '' : 'mr-0.5'} />
      ))}
    </span>
  )
}

/** 見本の大きな 6 桁：上に日・週・月、下に A・B。携帯は上の結論の 1 行に出すので隠す */
function StageDigitGroups({ code }: { code: string }) {
  return (
    <div className="flex items-end gap-3 max-sm:hidden" role="img" aria-label={codeLabel(code)}>
      {(['日', '週', '月'] as const).map((group, groupIndex) => (
        <div key={group} className="flex flex-col items-center gap-1" aria-hidden="true">
          <span className="text-[12px] font-semibold text-[var(--color-text-secondary)]">{group}</span>
          <span className="flex gap-[3px]">
            <DigitChip digit={code[groupIndex * 2]} />
            <DigitChip digit={code[groupIndex * 2 + 1]} />
          </span>
          <span className="flex gap-[3px]">
            <span className={`w-[34px] text-center ${LABEL}`}>A</span>
            <span className={`w-[34px] text-center ${LABEL}`}>B</span>
          </span>
        </div>
      ))}
    </div>
  )
}

function DigitChip({ digit, small = false, outlined = false, className = '' }: { digit: string; small?: boolean; outlined?: boolean; className?: string }) {
  const valid = digit >= '1' && digit <= '6'
  return (
    <span
      className={`num inline-flex shrink-0 items-center justify-center font-semibold ${
        small ? 'h-[22px] w-[22px] rounded-[4px] text-[12.5px]' : 'h-[34px] w-[34px] rounded-[5px] text-[17px]'
      } ${outlined ? 'outline outline-2 outline-offset-1 outline-[var(--color-text-primary)]' : ''} ${className}`}
      style={valid
        ? { background: `var(--color-stage-${digit}-bg)`, color: `var(--color-stage-${digit}-text)` }
        : { background: 'var(--color-surface-muted)', color: 'var(--color-text-tertiary)' }}
      title={valid ? `${digit} ${STAGE_LABELS[Number(digit)]}` : '未判定'}
    >
      {valid ? digit : '—'}
    </span>
  )
}
