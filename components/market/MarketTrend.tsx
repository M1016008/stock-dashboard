// components/market/MarketTrend.tsx
// マーケットの推移の図（設計 05-market-trend-design.md の 1 章、T3）。直近 1 年の 3 つの図。サーバーで SVG を描く。
// ① 線より上の割合（25・75・150 日） ② 騰落ライン ③ 6 ステージの上昇−下降（日足A・週足A・月足A）。
// どの図にも指数（日本株 TOPIX・米国株 SPY）を薄い点線で重ねる（形だけ。指数の目盛りは出さない）。
// 値はその日の観測で、売買のサインではない。「強い・弱い」の言葉は使わない（オーナー 1/1）。

import { formatCount } from '@/components/today/today-format'
import { formatPoint, formatShare } from '@/lib/market-page'
import { MARKET_TREND_AXES, MARKET_TREND_MA, seriesRange, trendPath, type MarketTrendSeries } from '@/lib/market-trend'
import { formatTodayDate } from '@/lib/today-status'

const W = 600
const H = 110
const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
const PANEL = 'flex min-w-0 flex-col gap-1.5 rounded-[6px] border border-[var(--color-border-subtle)] p-2.5'
const PANEL_TITLE = 'm-0 text-[13px] font-normal text-[var(--color-text-secondary)]'
// 線の見分け：色と破線の両方で分ける（色だけに頼らない）
const STROKES = [
  { color: 'var(--color-brand-700)', dash: undefined },
  { color: 'var(--color-text-secondary)', dash: '5 3' },
  { color: 'var(--color-text-tertiary)', dash: '1.5 2.5' },
] as const

type Line = { label: string; values: readonly (number | null)[]; latest: string }

function Chart({ lines, index, indexLabel, baseline, name }: {
  lines: readonly Line[]
  index: readonly (number | null)[]
  indexLabel: string
  /** 横の基準線（割合の 50%・差の 0） */
  baseline: number | null
  name: string
}) {
  const range = seriesRange(...lines.map((line) => line.values), baseline == null ? [] : [baseline])
  const indexRange = seriesRange(index)
  const indexPath = indexRange ? trendPath(index, W, H, indexRange) : null
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-0.5 p-0 text-[11.5px]">
        {lines.map((line, position) => (
          <li key={line.label} className="flex items-center gap-1 whitespace-nowrap">
            <svg width="18" height="6" aria-hidden="true"><line x1="0" y1="3" x2="18" y2="3" stroke={STROKES[position].color} strokeWidth="2" strokeDasharray={STROKES[position].dash} /></svg>
            <span className="text-[var(--color-text-secondary)]">{line.label}</span>
            <b className="tabular-nums text-[var(--color-text-primary)]">{line.latest}</b>
          </li>
        ))}
        {indexPath && <li className={MUTED}>点線の灰色：{indexLabel}（形だけ）</li>}
      </ul>
      {range ? (
        <svg viewBox={`-2 -4 ${W + 4} ${H + 8}`} preserveAspectRatio="none" className="h-[110px] w-full" role="img" aria-label={name} data-market-trend={name}>
          {baseline != null && (
            <line x1="0" x2={W} y1={H - ((baseline - range.min) / (range.max - range.min || 1)) * H} y2={H - ((baseline - range.min) / (range.max - range.min || 1)) * H}
              stroke="var(--color-border-default)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          )}
          {indexPath && <path d={indexPath} fill="none" stroke="var(--color-border-strong)" strokeWidth="1" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />}
          {lines.map((line, position) => {
            const path = trendPath(line.values, W, H, range)
            return path ? <path key={line.label} d={path} fill="none" stroke={STROKES[position].color} strokeWidth="1.6" strokeDasharray={STROKES[position].dash} vectorEffect="non-scaling-stroke" /> : null
          })}
        </svg>
      ) : (
        <span className={MUTED}>— 値が無い</span>
      )}
    </div>
  )
}

/** 最後の日の値（その日が欠けていれば「—」。前の日の値を最後の日の値として出さない。Codex T1〜T3 1 周目） */
const lastValue = (values: readonly (number | null)[]) => values.at(-1) ?? null

export function MarketTrend({ series, indexLabel }: { series: MarketTrendSeries; indexLabel: string }) {
  const first = series.dates[0]
  const last = series.dates.at(-1)!
  const gaps = series.adLine.filter((value) => value == null).length
  return (
    <div className="flex min-w-0 flex-col gap-2" data-market-today="trend">
      <span className={MUTED}>
        {formatTodayDate(first)}〜{formatTodayDate(last)}（{formatCount(series.dates.length)} 日）。右の数は最後の日の値。値はその日の観測で、売買のサインではない
      </span>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className={PANEL}>
          <h3 className={PANEL_TITLE}>① 終値が移動平均線より上の割合</h3>
          <Chart name="above-ma" indexLabel={indexLabel} baseline={0.5}
            lines={MARKET_TREND_MA.map((period) => ({ label: `${period} 日線`, values: series.above[period], latest: formatShare(lastValue(series.above[period])) }))}
            index={series.index} />
          <span className={MUTED}>横の線は 50%</span>
        </div>
        <div className={PANEL}>
          <h3 className={PANEL_TITLE}>② 騰落ライン（値上がり − 値下がりの累計）</h3>
          <Chart name="ad-line" indexLabel={indexLabel} baseline={0}
            lines={[{ label: '累計', values: series.adLine, latest: (() => { const value = lastValue(series.adLine); return value == null ? '—' : `${value > 0 ? '+' : value < 0 ? '−' : ''}${formatCount(Math.abs(value))}` })() }]}
            index={series.index} />
          <span className={MUTED}>{formatTodayDate(first)} から、その日の値上がり − 値下がりを足した数{gaps > 0 ? `。前の営業日と比べられない ${formatCount(gaps)} 日は足さず、線を切った` : ''}</span>
        </div>
        <div className={PANEL}>
          <h3 className={PANEL_TITLE}>③ 6 ステージの上昇（1）−下降（4）</h3>
          <Chart name="stage-spread" indexLabel={indexLabel} baseline={0}
            lines={MARKET_TREND_AXES.map((axis) => ({ label: axis.label, values: series.spread[axis.key], latest: formatPoint(lastValue(series.spread[axis.key])) }))}
            index={series.index} />
          <span className={MUTED}>ステージが決まった銘柄の中の割合の差。横の線は 0</span>
        </div>
      </div>
    </div>
  )
}
