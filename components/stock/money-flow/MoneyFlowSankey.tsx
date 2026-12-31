'use client'

import { useId, useLayoutEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { layoutWithLabels, placeLabels, type DrawnDiagram, type PlacedNode } from '@/lib/money-flow-layout'
import {
  bandLook, formatYen, labelLines, labelWidth, MONEY_FLOW_LOOK, nodeLooks, screenOrder, type AmountFormat, type FlowMeaning, type NodeLook,
} from '@/lib/money-flow-view'

// Every color and size comes from MONEY_FLOW_LOOK (lib/money-flow-view.ts, ⑤'s finishing mock), the one place to change them.
const { color: COLOR, band: BAND, hatch: HATCH, dim: DIM, ink: INK, chosen: CHOSEN } = MONEY_FLOW_LOOK
const MEANINGS = Object.keys(COLOR) as FlowMeaning[]

export function MoneyFlowSankey({ diagram, title, base, selected, onSelect, related, format = formatYen, minWidth, height }: {
  diagram: DrawnDiagram
  title: string
  /** What the shares are of: sales, or total assets on the balance sheet. */
  base: number | null
  selected: string | null
  onSelect: (id: string | null) => void
  /** The items kept when one is chosen (the three statements' relations); the chosen one's neighbours if left out. */
  related?: ReadonlySet<string>
  /** How amounts are written (yen by default; a US company passes dollars). */
  format?: AmountFormat
  minWidth?: number
  height?: number
}) {
  // The box is held in state (a callback ref), so the width is taken whenever the box appears, and taken at once
  // before paint, not only when the ResizeObserver first answers (1440 shots of 12/31 drew 860px in a 1300px box).
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [boxWidth, setBoxWidth] = useState<number>(minWidth ?? MONEY_FLOW_LOOK.desktop.minWidth)
  useLayoutEffect(() => {
    if (!box) return
    setBoxWidth(Math.floor(box.clientWidth))
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setBoxWidth(Math.floor(box.clientWidth)))
    observer.observe(box)
    return () => observer.disconnect()
  }, [box])
  const hatch = `hatch-${useId().replace(/:/g, '')}`
  // A phone's sizes below 640px (⑤'s phone column); the diagram keeps its least width and scrolls sideways.
  const SIZE = boxWidth < 640 ? MONEY_FLOW_LOOK.phone : MONEY_FLOW_LOOK.desktop
  const LINE = SIZE.line
  const least = minWidth ?? SIZE.minWidth
  const tallest = height ?? SIZE.flowHeight
  const width = Math.max(least, boxWidth)
  const widthOf = (lines: readonly string[]) => labelWidth(lines, SIZE.nameFont)

  const layout = useMemo(() => {
    const quiet = new Set(diagram.rests.filter((rest) => rest.reason === 'rounding').map((rest) => rest.id))
    return layoutWithLabels(screenOrder(diagram), {
      width, height: tallest, nodeWidth: SIZE.bar, gap: SIZE.gap, quiet, widthOf: (node) => labelWidth(labelLines(node, base, format), SIZE.nameFont),
    })
  }, [diagram, width, tallest, base, format, SIZE])
  const looks = useMemo(() => nodeLooks(diagram), [diagram])

  const kept = useMemo(() => {
    if (!selected) return null
    if (related) return new Set([...related, selected])
    return new Set([selected, ...diagram.links.flatMap((link) => (link.from === selected ? [link.to] : link.to === selected ? [link.from] : []))])
  }, [diagram, selected, related])

  if (!layout) return <p className="text-[12px] text-[var(--color-text-secondary)]">{title}：図の並べ方を決められませんでした。</p>
  const nw = layout.nodeWidth
  const choose = (id: string) => onSelect(selected === id ? null : id)
  const keys = (event: KeyboardEvent, id?: string) => {
    if (event.key === 'Escape') onSelect(null)
    else if (id && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); choose(id) }
  }

  const lookOf = (id: string): NodeLook => looks.get(id) ?? { meaning: 'asset', hatched: false }
  // A bar: its color, or white with its color's stripes and outline when hatched; the chosen one a dark outline.
  const fill = (placed: PlacedNode) => {
    const look = lookOf(placed.node.id)
    return look.hatched ? `url(#${hatch}-bar-${look.meaning})` : COLOR[look.meaning]
  }
  const stroke = (placed: PlacedNode) => {
    if (selected === placed.node.id) return CHOSEN.outline
    const look = lookOf(placed.node.id)
    return look.hatched ? COLOR[look.meaning] : 'none'
  }
  const spots = placeLabels(layout.nodes, nw, (placed) => widthOf(labelLines(placed.node, base, format)))
  // A label moved down past the last box makes the picture taller rather than being cut off.
  const tall = Math.ceil(Math.max(layout.height, ...[...spots.values()].filter((spot) => !spot.listed).map((spot) => spot.top + LINE + 8)))
  // Names that would sit past another box (lib/money-flow-layout.ts placeLabels) go to a list under the diagram.
  const listed = layout.nodes.filter((placed) => spots.get(placed.node.id)?.listed)
  const text = (placed: PlacedNode) => {
    const spot = spots.get(placed.node.id)
    if (!spot || spot.listed) return null
    const [name, amount] = labelLines(placed.node, base, format)
    const { x, top, anchor, leader } = spot
    return (
      <>
        {leader && <line x1={leader.x} y1={leader.y} x2={x} y2={top - 12} stroke={INK.leader} strokeWidth={0.75} />}
        <text x={x} y={top} textAnchor={anchor} fontSize={SIZE.nameFont} paintOrder="stroke" stroke={INK.halo} strokeWidth={3} strokeLinejoin="round">
          <tspan fontWeight={SIZE.nameWeight} fill={INK.name}>{name}</tspan>
          <tspan x={x} dy={LINE} fontSize={SIZE.amountFont} fontWeight={500} fill={INK.amount} style={{ fontVariantNumeric: 'tabular-nums' }}>{amount}</tspan>
        </text>
      </>
    )
  }

  return (
    <div ref={setBox} className="overflow-x-auto" onKeyDown={(event) => keys(event)}>
      {boxWidth < least && <p className="sticky left-0 mb-1 text-[11px] text-[var(--color-text-tertiary)]">図は横に動かすと全体が見えます（文字は縮めていません）</p>}
      <svg width={layout.width} height={tall} viewBox={`0 0 ${layout.width} ${tall}`} role="group" aria-label={title}
        style={{ display: 'block', fontFamily: 'Inter, "Noto Sans JP", sans-serif' }}>
        <defs>
          {MEANINGS.flatMap((meaning) => [
            <pattern key={`bar-${meaning}`} id={`${hatch}-bar-${meaning}`} width={HATCH.gap} height={HATCH.gap} patternUnits="userSpaceOnUse" patternTransform={`rotate(${HATCH.angle})`}>
              <rect width={HATCH.gap} height={HATCH.gap} fill={HATCH.barGround} />
              <rect width={HATCH.line} height={HATCH.gap} fill={COLOR[meaning]} />
            </pattern>,
            <pattern key={`band-${meaning}`} id={`${hatch}-band-${meaning}`} width={HATCH.gap} height={HATCH.gap} patternUnits="userSpaceOnUse" patternTransform={`rotate(${HATCH.angle})`}>
              <rect width={HATCH.gap} height={HATCH.gap} fill={BAND[meaning]} />
              <rect width={HATCH.line} height={HATCH.gap} fill={HATCH.bandLine[meaning]} />
            </pattern>,
          ])}
        </defs>
        {layout.links.map((placed) => {
          const { x0, x1, y0, y1, width: band } = placed
          const middle = (x0 + x1) / 2
          const dim = kept && !(kept.has(placed.link.from) && kept.has(placed.link.to))
          const look = bandLook(placed.link, looks)
          return (
            <path key={`${placed.link.from}>${placed.link.to}`} fill={look.hatched ? `url(#${hatch}-band-${look.meaning})` : BAND[look.meaning]} fillOpacity={dim ? DIM.band : 1}
              d={`M${x0} ${y0}C${middle} ${y0} ${middle} ${y1} ${x1} ${y1}V${y1 + band}C${middle} ${y1 + band} ${middle} ${y0 + band} ${x0} ${y0 + band}Z`} />
          )
        })}
        {layout.nodes.map((placed) => {
          const [name, amount] = labelLines(placed.node, base, format)
          return (
            <g key={placed.node.id} role="button" tabIndex={0} aria-pressed={selected === placed.node.id} aria-label={`${name} ${amount}`}
              opacity={kept && !kept.has(placed.node.id) ? DIM.bar : 1} style={{ cursor: 'pointer', outlineOffset: 2 }}
              onClick={() => choose(placed.node.id)} onKeyDown={(event) => keys(event, placed.node.id)}>
              <rect x={placed.x - 6} y={placed.y - 4} width={nw + 12} height={placed.height + 8} fill="transparent" />
              <rect x={placed.x} y={placed.y} width={nw} height={placed.height} fill={fill(placed)} stroke={stroke(placed)}
                strokeWidth={selected === placed.node.id ? CHOSEN.width : HATCH.barOutline} />
              {text(placed)}
            </g>
          )
        })}
      </svg>
      {listed.length > 0 && (
        <p className="sticky left-0 mt-1 text-[12px]" style={{ color: INK.small }}>
          名前を図に置けなかった項目（押すと図の棒が濃く残ります）：
          {listed.map((placed, index) => {
            const [name, amount] = labelLines(placed.node, base, format)
            return (
              <span key={placed.node.id}>{index > 0 ? '、' : ''}
                <button type="button" aria-pressed={selected === placed.node.id} onClick={() => choose(placed.node.id)}
                  className="underline decoration-dotted underline-offset-2 focus-visible:outline focus-visible:outline-2"
                  style={selected === placed.node.id ? { color: INK.selected } : undefined}>
                  <span style={{ color: selected === placed.node.id ? INK.selected : INK.name }}>{name}</span> <span className="tabular-nums" style={{ color: INK.amount }}>{amount}</span>
                </button>
              </span>
            )
          })}
        </p>
      )}
      {diagram.aside.length > 0 && (
        <p className="sticky left-0 mt-1 text-[12px]" style={{ color: INK.small }}>
          図に帯で描かない項目（押すと説明）：
          {diagram.aside.map((node, index) => {
            const [name, amount] = labelLines(node, base, format)
            return (
              <span key={node.id}>{index > 0 ? '、' : ''}
                <button type="button" aria-pressed={selected === node.id} onClick={() => choose(node.id)}
                  className="underline decoration-dotted underline-offset-2 focus-visible:outline focus-visible:outline-2"
                  style={selected === node.id ? { color: INK.selected } : undefined}>
                  <span style={{ color: selected === node.id ? INK.selected : INK.name }}>{name}</span> <span className="tabular-nums" style={{ color: INK.amount }}>{amount}</span>
                </button>
              </span>
            )
          })}
        </p>
      )}
    </div>
  )
}
