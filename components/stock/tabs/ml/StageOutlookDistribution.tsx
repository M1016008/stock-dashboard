'use client'

// 騰落率の山（見本 06、1/2 ④の変更 5 つ込み）。「次の 6 ステージの見通し」の帯のすぐ下、行き先のコードの表の上。
// このコードの場面（棒）と、同じ定義・同じ期間の全部の場面（階段の線）の N 日後の騰落率の分かれ方。表を読むだけ。

import { useEffect, useRef, useState } from 'react'
import {
  buildStageOutlookHistogram,
  formatStageOutlookReturn,
  stageOutlookDistributionShortage,
  type StageOutlookDistributionRow,
} from '@/lib/stage-outlook-view'
import type { StageOutlookReturnSummaryRow } from '@/lib/stage-outlook'

const BAR = { up: '#d9898a', down: '#7fa7d6' } as const
const CODE_LINE = '#a31515'
const ALL_LINE = '#334155'
const count = (value: number) => value.toLocaleString('ja-JP')
/** 数の表の幅。全体がこの幅＋図の最小の幅より狭いときは、表を図の下に置く（md〜1,280 の画面は下） */
const STATS_WIDTH = 540
const SIDE_BY_SIDE_MIN = 1240

export function StageOutlookDistribution({
  horizon,
  row,
  nFlat,
  pending,
  toggle,
}: {
  horizon: number
  /** v2 のその期間の分布。v1 だけのとき（pending）は null */
  row: StageOutlookDistributionRow | null
  /** このコードの「変わらず」の件数（山の件数に入る。帯の件数には入らない） */
  nFlat: number
  pending: boolean
  toggle: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-2" data-stage-outlook-distribution={pending ? 'pending' : row ? 'ready' : 'empty'}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <h4 className="m-0 text-[13px] font-bold text-[var(--color-text-primary)]">騰落率の山（{horizon}日後）</h4>
        <span className="text-[11px] text-[var(--color-text-tertiary)]">この 6 桁の場面と、全部の場面の {horizon} 日後の騰落率の分かれ方</span>
        {toggle}
      </div>
      {pending ? (
        <p className="m-0 rounded-[6px] border border-dashed border-[var(--color-border-default)] bg-[#fafbfc] px-3 py-5 text-center text-[12.5px] text-[var(--color-text-secondary)]">
          騰落率の山は準備中です（表を作った後に出ます）。
        </p>
      ) : !row || row.all.n === 0 ? (
        <p className="m-0 text-[12.5px] text-[var(--color-text-secondary)]">この期間の騰落率の場面はありません。</p>
      ) : (
        <Ready horizon={horizon} row={row} nFlat={nFlat} />
      )}
    </div>
  )
}

function Ready({ horizon, row, nFlat }: { horizon: number; row: StageOutlookDistributionRow; nFlat: number }) {
  const shortage = stageOutlookDistributionShortage(row.code)
  const box = useRef<HTMLDivElement>(null)
  const [outer, setOuter] = useState(0)
  useEffect(() => {
    const element = box.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setOuter(Math.floor(entry.contentRect.width)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  // 図と表を横に並べるのは、表（STATS_WIDTH）が入る幅のときだけ。並べないときは図が全部の幅
  const sideBySide = outer >= SIDE_BY_SIDE_MIN
  const width = sideBySide ? outer - STATS_WIDTH - 18 : outer
  const narrow = width > 0 && width < 480
  return (
    <>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[11.5px] text-[var(--color-text-secondary)]">
        <span>
          <Swatch color={BAR.up} /><Swatch color={BAR.down} className="-ml-[3px]" />
          このコードの場面（<Nowrap>{count(row.code.n)} 件</Nowrap>・<Nowrap>{count(row.code.nTickers)} 銘柄</Nowrap>
          {nFlat > 0 && <>、変わらず <Nowrap>{count(nFlat)} 件</Nowrap>を含む</>}）
        </span>
        <span><Line color={ALL_LINE} />全部の場面（同じ定義・同じ期間、<Nowrap>{count(row.all.n)} 件</Nowrap>・<Nowrap>{count(row.all.nTickers)} 銘柄</Nowrap>）</span>
        {!shortage && <span><Line color={CODE_LINE} />真ん中の値（このコード）</span>}
        <span><Line color={ALL_LINE} dashed />真ん中の値（全部）</span>
      </div>
      {shortage && <p className="m-0 text-[11.5px] font-bold text-[#92400e]">データ不足：{shortage}。このコードの棒を薄くし、真ん中の値とばらつきは出しません。</p>}
      <div ref={box} className={`flex gap-3 ${sideBySide ? 'flex-row items-start gap-[18px]' : 'flex-col'}`} data-stage-outlook-layout={sideBySide ? 'side' : 'stack'}>
        <div className="min-w-0 flex-none" style={{ width: width || undefined }}>
          {width > 0 && (
            <>
              <Histogram width={width} narrow={narrow} horizon={horizon} row={row} shortage={shortage != null} />
              {!shortage && <Spread width={width} narrow={narrow} code={row.code} all={row.all} />}
              {!shortage && <p className="m-0 text-[11px] text-[var(--color-text-tertiary)]" style={{ paddingLeft: narrow ? 30 : 38 }}>帯：細い線＝10〜90%、四角＝25〜75%、縦の線＝真ん中の値</p>}
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5" style={sideBySide ? { width: STATS_WIDTH } : undefined}>
          <Stats code={row.code} all={row.all} shortage={shortage != null} />
          <p className="m-0 text-[11px] text-[var(--color-text-tertiary)]">
            縦は割合（その側の件数で割る。件数が違う 2 つを重ねるため）。{narrow && '狭い幅では 2% ずつにまとめる（割合は足す）。'}
          </p>
        </div>
      </div>
    </>
  )
}

function Nowrap({ children }: { children: React.ReactNode }) {
  return <span className="num whitespace-nowrap">{children}</span>
}

function Swatch({ color, className = '' }: { color: string; className?: string }) {
  return <i aria-hidden="true" className={`mr-1 inline-block h-[9px] w-3.5 rounded-[1px] align-middle ${className}`} style={{ background: color }} />
}

function Line({ color, dashed = false }: { color: string; dashed?: boolean }) {
  return <i aria-hidden="true" className="mr-1 inline-block w-[18px] align-middle" style={{ borderTop: `2px ${dashed ? 'dashed' : 'solid'} ${color}` }} />
}

/** 山と帯で同じ横の目盛り（騰落率 → x）。端の 2 つの区間は 1 本ずつ、間は step% で 1 本 */
function returnAxis(width: number, narrow: boolean) {
  const step: 1 | 2 = narrow ? 2 : 1
  const L = narrow ? 30 : 38
  const R = 8
  const n = 2 + 60 / step
  const bw = (width - L - R) / n
  const xOf = (value: number) => (value <= -30 ? L + bw * 0.5 : value >= 30 ? L + bw * (n - 0.5) : L + bw * (1 + (value + 30) / step))
  return { step, L, R, n, bw, xOf }
}

function Histogram({ width, narrow, horizon, row, shortage }: { width: number; narrow: boolean; horizon: number; row: StageOutlookDistributionRow; shortage: boolean }) {
  const { step, L, R, n, bw, xOf } = returnAxis(width, narrow)
  const bars = buildStageOutlookHistogram(row.codeBins, row.allBins, step)
  const H = narrow ? 170 : 210
  const T = 16
  const B = 34
  const peak = Math.max(...bars.map((bar) => Math.max(bar.codeShare, bar.allShare)), 0.01)
  const ymax = (Math.ceil((peak * 100) / 2) * 2) / 100
  const y = (share: number) => T + (H - T - B) * (1 - share / ymax)
  const gridStep = ymax > 0.08 ? 0.04 : 0.02
  const grid: number[] = []
  for (let g = 0; g <= ymax + 1e-9; g += gridStep) grid.push(g)
  let stairs = ''
  bars.forEach((bar, i) => {
    const x0 = L + i * bw
    stairs += `${i ? 'L' : 'M'}${x0},${y(bar.allShare)}L${x0 + bw},${y(bar.allShare)}`
  })
  const ticks = narrow ? [-30, -20, -10, 0, 10, 20, 30] : [-30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30]
  const sign = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`
  const zeroX = xOf(0)
  return (
    <svg viewBox={`0 0 ${width} ${H}`} width={width} height={H} role="img" aria-label={`${horizon}日後の騰落率の分布`} className="block max-w-full">
      {grid.map((g) => (
        <g key={g}>
          <line x1={L} x2={width - R} y1={y(g)} y2={y(g)} stroke="#e8ecf1" />
          <text x={L - 4} y={y(g) + 3.5} textAnchor="end" fontSize={10} fill="#64748b" className="num">{Math.round(g * 100)}%</text>
        </g>
      ))}
      {bars.map((bar, i) => (
        <rect
          key={i}
          x={L + i * bw + 0.5}
          y={y(bar.codeShare)}
          width={Math.max(1, bw - 1)}
          height={y(0) - y(bar.codeShare)}
          fill={bar.hi != null && bar.hi <= 0 ? BAR.down : BAR.up}
          opacity={shortage ? 0.35 : 1}
        />
      ))}
      <path d={stairs} fill="none" stroke={ALL_LINE} strokeWidth={1.5} />
      <line x1={zeroX} x2={zeroX} y1={T - 6} y2={y(0)} stroke="#111827" strokeWidth={1} />
      {/* 「0%」は 0 の線の左（このコードの真ん中の値の線が 0 の右に近くても重ならない） */}
      <text x={zeroX - 3} y={T - 1} textAnchor="end" fontSize={10} fill="#111827">0%</text>
      {!shortage && row.code.p50 != null && <line x1={xOf(row.code.p50)} x2={xOf(row.code.p50)} y1={T} y2={y(0)} stroke={CODE_LINE} strokeWidth={1.5} data-median="code" />}
      {row.all.p50 != null && <line x1={xOf(row.all.p50)} x2={xOf(row.all.p50)} y1={T} y2={y(0)} stroke={ALL_LINE} strokeWidth={1.2} strokeDasharray="3 3" data-median="all" />}
      <line x1={L} x2={width - R} y1={y(0)} y2={y(0)} stroke="#94a3b8" />
      {ticks.map((v) => (
        <text key={v} x={v === -30 ? L + bw : v === 30 ? L + bw * (n - 1) : xOf(v)} y={y(0) + 13} textAnchor="middle" fontSize={10} fill="#475569" className="num">{sign(v)}</text>
      ))}
      <text x={L + bw * 0.5} y={y(0) + 26} fontSize={9.5} fill="#64748b">−30未満</text>
      <text x={width - R} y={y(0) + 26} textAnchor="end" fontSize={9.5} fill="#64748b">+30以上</text>
      {!narrow && <text x={(L + width - R) / 2} y={y(0) + 26} textAnchor="middle" fontSize={9.5} fill="#64748b">{horizon}日後の騰落率（%、{step}% きざみ）</text>}
    </svg>
  )
}

/** ばらつきの帯（同じ横の目盛り）。データ不足のときは出さない */
function Spread({ width, narrow, code, all }: { width: number; narrow: boolean; code: StageOutlookReturnSummaryRow; all: StageOutlookReturnSummaryRow }) {
  const { L, xOf: x } = returnAxis(width, narrow)
  const H = 44
  const band = (row: StageOutlookReturnSummaryRow, yy: number, color: string, label: string) => {
    if (row.p10 == null || row.p25 == null || row.p50 == null || row.p75 == null || row.p90 == null) return null
    return (
      <g>
        <text x={L - 4} y={yy + 4} textAnchor="end" fontSize={9.5} fill="#475569">{label}</text>
        <line x1={x(row.p10)} x2={x(row.p90)} y1={yy} y2={yy} stroke={color} strokeWidth={1.5} />
        <rect x={x(row.p25)} y={yy - 5} width={Math.max(1, x(row.p75) - x(row.p25))} height={10} fill={color} fillOpacity={0.28} stroke={color} />
        <line x1={x(row.p50)} x2={x(row.p50)} y1={yy - 7} y2={yy + 7} stroke={color} strokeWidth={2} />
      </g>
    )
  }
  return (
    <svg viewBox={`0 0 ${width} ${H}`} width={width} height={H} aria-hidden="true" className="block max-w-full">
      <line x1={x(0)} x2={x(0)} y1={2} y2={H - 2} stroke="#111827" />
      {band(code, 13, CODE_LINE, 'この')}
      {band(all, 32, ALL_LINE, '全部')}
    </svg>
  )
}

/** 数の表。データ不足のこのコードは、真ん中の値・25〜75%・10〜90% を「データ不足」にする（件数・銘柄は出す） */
function Stats({ code, all, shortage }: { code: StageOutlookReturnSummaryRow; all: StageOutlookReturnSummaryRow; shortage: boolean }) {
  const r = formatStageOutlookReturn
  const rows = [
    { key: 'code', label: <span className="font-bold" style={{ color: CODE_LINE }}>このコード</span>, row: code, short: shortage },
    { key: 'all', label: <span>全部の場面</span>, row: all, short: false },
  ]
  return (
    <>
      <table className="w-full border-collapse text-[12px] max-sm:hidden">
        <thead>
          <tr className="text-[11px] text-[var(--color-text-tertiary)]">
            <th className="px-1 py-0.5 text-left font-normal" />
            <th className="whitespace-nowrap px-1 py-0.5 text-right font-normal">真ん中の値</th>
            <th className="whitespace-nowrap px-1 py-0.5 text-right font-normal">25〜75%</th>
            <th className="whitespace-nowrap px-1 py-0.5 text-right font-normal">10〜90%</th>
            <th className="whitespace-nowrap px-1 py-0.5 text-right font-normal">件数</th>
            <th className="whitespace-nowrap px-1 py-0.5 text-right font-normal">銘柄</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, row, short }) => (
            <tr key={key} className="border-t border-[var(--color-border-soft)]" data-stage-outlook-stats={key}>
              <td className="whitespace-nowrap px-1 py-[3px]">{label}</td>
              {short ? (
                <td colSpan={3} className="whitespace-nowrap px-1 py-[3px] text-center font-bold text-[#92400e]">データ不足</td>
              ) : (
                <>
                  <td className="num whitespace-nowrap px-1 py-[3px] text-right">{r(row.p50)}</td>
                  <td className="num whitespace-nowrap px-1 py-[3px] text-right">{r(row.p25)}〜{r(row.p75)}</td>
                  <td className="num whitespace-nowrap px-1 py-[3px] text-right">{r(row.p10)}〜{r(row.p90)}</td>
                </>
              )}
              <td className="num whitespace-nowrap px-1 py-[3px] text-right">{count(row.n)}</td>
              <td className="num whitespace-nowrap px-1 py-[3px] text-right">{count(row.nTickers)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-col sm:hidden">
        {rows.map(({ key, label, row, short }) => (
          <div key={key} className="border-t border-[var(--color-border-soft)] py-1 text-[11.5px] leading-relaxed" data-stage-outlook-stats-card={key}>
            {label}
            <br />
            {short ? <span className="font-bold text-[#92400e]">真ん中の値・ばらつき：データ不足</span> : (
              <>真ん中の値 <b className="num">{r(row.p50)}</b>・25〜75% <span className="num">{r(row.p25)}〜{r(row.p75)}</span><br />10〜90% <span className="num">{r(row.p10)}〜{r(row.p90)}</span></>
            )}
            ・<Nowrap>{count(row.n)} 件</Nowrap>・<Nowrap>{count(row.nTickers)} 銘柄</Nowrap>
          </div>
        ))}
      </div>
    </>
  )
}
