'use client'
// 日経平均のページの主役の図：同じ日の 1 銘柄の桁を、左の桁から右の桁へ 1 本の帯でつないで束ねた図（時間の流れではない）。
// どの列も上から 1・2・3・4・5・6（＋データなし）。帯の太さは銘柄数、色は左の柱のステージ。色は main の決まりの CSS 変数だけ。
// 狭い幅で 6 桁全部のときは 2 段（上に 6 列の小さな柱、下にとなり合う 2 列を大きく。見本 07b の 390）。描き方は同じ layoutFlow。
import { useEffect, useRef, useState } from 'react'
import {
  NK225_DIGIT_LABELS, NK225_PROVISIONAL_DIGITS, buildFlow, layoutFlow, type FlowBox, type FlowLayout, type Nk225Member, type Nk225Picks,
} from '@/lib/nk225-page'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { STAGE_INK } from '@/lib/stage-colors'

const ARROW = 'h-11 w-10 shrink-0 rounded-md border border-[var(--color-border-default)] bg-[var(--color-surface-base)] text-lg text-[var(--color-text-secondary)] disabled:opacity-40'
const stageFill = (slot: number) => (slot === 6 ? 'url(#nk225-none)' : `var(--color-stage-${slot + 1}-bg)`)
const stageEdge = (slot: number) => (slot === 6 ? 'var(--color-border-strong)' : `var(--stage-${slot + 1})`) // 枠は案 E（字には使わない）
const stageInk = (slot: number) => (slot === 6 ? 'var(--color-text-secondary)' : STAGE_INK[slot + 1]) // 上の帯の字（STAGE_INK に CSS 変数は無い）
const BAND_ALPHA = [0.42, 0.7, 0.7, 0.42, 0.8, 0.62, 0.8] // 見本 07c 3-1（1〜6、データなし）
const slotName = (slot: number) => (slot === 6 ? 'データなし' : `${slot + 1} ${STAGE_LABELS[slot + 1]}`)

export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!ref.current) return
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

interface DrawProps {
  layout: FlowLayout
  active: boolean // 絞り込み・柱の選びがあるとき（選ばなかった銘柄を灰色で残す）
  picks: Nk225Picks
  onPick?: (digit: number, slot: number) => void
  labels: boolean
  top: number
}

function Diagram({ layout, active, picks, onPick, labels, top }: DrawProps) {
  const { barWidth } = layout
  const band = (b: FlowLayout['bands'][number][number], thick: number) => {
    const x0 = b.from.x + barWidth
    const x1 = b.to.x
    const mid = (x0 + x1) / 2
    return `M${x0},${b.y0} C${mid},${b.y0} ${mid},${b.y1} ${x1},${b.y1} L${x1},${b.y1 + thick} C${mid},${b.y1 + thick} ${mid},${b.y0 + thick} ${x0},${b.y0 + thick} Z`
  }
  const box = (item: FlowBox) => {
    const pressed = picks.get(item.digit) === (item.slot === 6 ? 0 : item.slot + 1)
    const name = `${NK225_DIGIT_LABELS[item.digit]} ${slotName(item.slot)} ${active ? `${item.lit} / ` : ''}${item.count} 銘柄`
    const press = () => onPick?.(item.digit, item.slot)
    const inner = (
      <>
        <rect x={item.x} y={item.y} width={barWidth} height={item.head + item.body} rx={2} fill="var(--color-surface-base)"
          stroke={pressed ? 'var(--color-text-primary)' : stageEdge(item.slot)} strokeWidth={pressed ? 2.5 : 1}
          strokeDasharray={item.count === 0 ? '3 2' : undefined} />
        {item.head > 0 && <rect x={item.x + 0.5} y={item.y + 0.5} width={barWidth - 1} height={item.head - 1} fill={stageFill(item.slot)} fillOpacity={0.28} />}
        {item.body > 0 && <rect x={item.x} y={item.y + item.head} width={barWidth} height={item.body} fill={stageFill(item.slot)} opacity={active ? 0.3 : 1} />}
        {active && item.lit > 0 && item.count > 0 && (
          <rect x={item.x} y={item.y + item.head} width={barWidth} height={(item.body * item.lit) / item.count} fill={stageFill(item.slot)} />
        )}
        {labels && (
          <text y={item.y + item.head - 5} fontSize={11} fontWeight={700} fill={stageInk(item.slot)}>
            <tspan x={item.x + 4}>{item.slot === 6 ? 'なし' : item.slot + 1}</tspan>
            <tspan x={item.x + barWidth - 4} textAnchor="end" fontWeight={400}>{active ? `${item.lit}/${item.count}` : item.count}</tspan>
          </text>
        )}
      </>
    )
    if (!onPick) return <g key={`${item.digit}-${item.slot}`}>{inner}</g>
    return (
      <g key={`${item.digit}-${item.slot}`} role="button" tabIndex={0} aria-pressed={pressed} aria-label={name} className="cursor-pointer outline-none focus-visible:[&>rect:first-child]:stroke-[var(--color-brand-700)]"
        onClick={press} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); press() } }}>
        <title>{name}</title>
        {inner}
      </g>
    )
  }
  return (
    <g transform={`translate(0,${top})`}>
      {layout.bands.flat().map((b, index) => (
        <g key={index}>
          <path d={band(b, b.thick)} fill={active ? 'var(--color-border-soft)' : stageFill(b.stage - 1)} fillOpacity={active ? 0.55 : BAND_ALPHA[b.stage - 1]} />
          {active && b.litThick > 0 && <path d={band(b, b.litThick)} fill={stageFill(b.stage - 1)} fillOpacity={BAND_ALPHA[b.stage - 1]} />}
        </g>
      ))}
      {layout.boxes.flat().map(box)}
    </g>
  )
}

// 列の上の名前（14）と確定・暫定（11）。暫定は .status-tag の warning の色（決まりの色。CSS 変数が無いので class で読む）
function Heads({ layout, digits }: { layout: FlowLayout; digits: readonly number[] }) {
  return (
    <div className="relative h-[38px]" aria-hidden>
      {layout.boxes.map((column, i) => (
        <span key={digits[i]} className="absolute top-0 flex -translate-x-1/2 flex-col items-center leading-tight" style={{ left: (column[0]?.x ?? 0) + layout.barWidth / 2 }}>
          <span className="text-[14px] font-bold text-[var(--color-text-primary)]">{NK225_DIGIT_LABELS[digits[i]]}</span>
          {NK225_PROVISIONAL_DIGITS.has(digits[i])
            ? <span className="status-tag !min-h-0 !px-1 !text-[11px]" data-tone="warning">暫定</span>
            : <span className="text-[11px] text-[var(--color-text-tertiary)]">確定</span>}
        </span>
      ))}
    </div>
  )
}

function Defs() {
  return (
    <defs>
      <pattern id="nk225-none" width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width={6} height={6} fill="var(--color-surface-muted)" />
        <line x1={0} y1={0} x2={0} y2={6} stroke="var(--color-border-strong)" strokeWidth={1.5} />
      </pattern>
    </defs>
  )
}

export function Nk225Flow({ members, digits, isLit, active, picks, onPick }: {
  members: readonly Nk225Member[]; digits: readonly number[]; isLit: (member: Nk225Member) => boolean
  active: boolean; picks: Nk225Picks; onPick: (digit: number, slot: number) => void
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [pair, setPair] = useState(0)
  const narrow = width > 0 && width < 640
  const twoStep = narrow && digits.length > 3
  const flow = buildFlow(members, digits, isLit)

  let body: React.ReactNode = null
  if (width > 0 && !twoStep) {
    const barWidth = narrow ? 66 : 76
    const layout = layoutFlow(flow, { width, height: 460, barWidth, head: 18, gap: 4 })
    body = (
      <>
      <Heads layout={layout} digits={digits} />
      <svg width={width} height={layout.height + 4} role="group" aria-label="ステージのつながりの図">
        <Defs />
        <Diagram layout={layout} active={active} picks={picks} onPick={onPick} labels top={0} />
      </svg>
      </>
    )
  } else if (twoStep) {
    const at = Math.min(pair, digits.length - 2)
    const mini = layoutFlow({ ...flow, links: [] }, { width, height: 80, barWidth: Math.min(44, width / 8), head: 0, gap: 1, pad: 4 })
    const shown = [digits[at], digits[at + 1]]
    const big = layoutFlow(buildFlow(members, shown, isLit), { width, height: 460, barWidth: 74, head: 18, gap: 4 })
    body = (
      <>
        <p className="mb-1 text-[11px] text-[var(--color-text-tertiary)]">{digits.length} つの桁の全体（押すと下で大きく見る）</p>
        <Heads layout={mini} digits={digits} />
        <svg width={width} height={mini.height + 4} role="group" aria-label="大きく見る桁を選ぶ">
          <Defs />
          <Diagram layout={mini} active={active} picks={picks} labels={false} top={0} />
          {mini.boxes.map((column, i) => {
            const chosen = i === at || i === at + 1
            return (
              <rect key={i} x={(column[0]?.x ?? 0) - 3} y={0} width={mini.barWidth + 6} height={mini.height + 3} rx={4}
                fill="transparent" stroke={chosen ? 'var(--color-brand-700)' : 'none'} strokeWidth={2} className="cursor-pointer"
                role="button" tabIndex={0} aria-label={`${NK225_DIGIT_LABELS[digits[i]]} を大きく見る`}
                onClick={() => setPair(Math.min(i, digits.length - 2))}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setPair(Math.min(i, digits.length - 2)) } }} />
            )
          })}
        </svg>
        <div className="mb-2 flex items-center justify-between gap-2">
          <button type="button" aria-label="左の 2 つの桁へ" disabled={at === 0} onClick={() => setPair(at - 1)} className={ARROW}>‹</button>
          <p className="m-0 text-center text-[13px] font-bold text-[var(--color-text-primary)]" aria-live="polite">
            {NK225_DIGIT_LABELS[shown[0]]} → {NK225_DIGIT_LABELS[shown[1]]}
            <span className="block text-[11px] font-normal text-[var(--color-text-tertiary)]">{digits.length - 1} つのうち {at + 1} つ目</span>
          </p>
          <button type="button" aria-label="右の 2 つの桁へ" disabled={at >= digits.length - 2} onClick={() => setPair(at + 1)} className={ARROW}>›</button>
        </div>
        <Heads layout={big} digits={shown} />
        <svg width={width} height={big.height + 4} role="group" aria-label={`${NK225_DIGIT_LABELS[shown[0]]} から ${NK225_DIGIT_LABELS[shown[1]]} へのつながり`}>
          <Defs />
          <Diagram layout={big} active={active} picks={picks} onPick={onPick} labels top={0} />
        </svg>
      </>
    )
  }
  return <div ref={ref} className="w-full min-w-0">{body}</div>
}
