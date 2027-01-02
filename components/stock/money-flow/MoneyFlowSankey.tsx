'use client'

import { useId, useLayoutEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { layoutNamed, type Box, type DrawnDiagram, type PlacedNode } from '@/lib/money-flow-layout'
import {
  bandLook, drawnWidth, formatYen, labelLines, MONEY_FLOW_LOOK, nameWidth, nodeLooks, screenOrder, type AmountFormat, type FlowMeaning, type NodeLook,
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
  const [boxWidth, setBoxWidth] = useState<number>(minWidth ?? 860)
  useLayoutEffect(() => {
    if (!box) return
    // A box not shown (width 0) keeps the width it had: laid out at 0 the bars fall outside (1/1 390 shots: blank).
    const take = () => setBoxWidth((previous) => drawnWidth(box.clientWidth, previous))
    take()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(take)
    observer.observe(box)
    return () => observer.disconnect()
  }, [box])
  const hatch = `hatch-${useId().replace(/:/g, '')}`
  // A phone's sizes below 640px (⑤'s phone column). The diagram fits the box (304px at 390, owner 12/31: names that
  // find no place become numbered circles and the list below), unless a least width is asked for.
  const SIZE = boxWidth < 640 ? MONEY_FLOW_LOOK.phone : MONEY_FLOW_LOOK.desktop
  const least = minWidth ?? 0
  const tallest = height ?? SIZE.flowHeight
  const width = Math.max(least, boxWidth)

  const named = useMemo(() => {
    const quiet = new Set(diagram.rests.filter((rest) => rest.reason === 'rounding').map((rest) => rest.id))
    return layoutNamed(screenOrder(diagram), {
      width, height: tallest, nodeWidth: SIZE.bar, gap: SIZE.gap, quiet, sizes: SIZE, sideMax: SIZE.sideMarginMax,
      widthOf: (node, two) => nameWidth(node, two, SIZE, base, format),
    })
  }, [diagram, width, tallest, base, format, SIZE])
  const layout = named?.layout ?? null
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
  const spots = named!.spots
  // A name placed below the last bar makes the picture taller rather than being cut off.
  const tall = Math.ceil(Math.max(layout.height, ...[...spots.values()].map((spot) => (spot.kind === 'listed' ? 0 : spot.box[3] + 4))))
  // Circles (numbered in the order placed) and the names with no place at all go to the list under the diagram.
  const circled = layout.nodes.flatMap((placed): Array<{ placed: PlacedNode; number: number | null }> => {
    const spot = spots.get(placed.node.id)
    return spot?.kind === 'circle' ? [{ placed, number: spot.number }] : spot?.kind === 'listed' ? [{ placed, number: null }] : []
  }).sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity))
  const leaderLine = (line: Box | undefined) => line && <line x1={line[0]} y1={line[1]} x2={line[2]} y2={line[3]} stroke={INK.leader} strokeWidth={1} />
  const text = (placed: PlacedNode) => {
    const spot = spots.get(placed.node.id)
    if (!spot || spot.kind === 'listed') return null
    if (spot.kind === 'circle') {
      const [cx, cy] = [(spot.box[0] + spot.box[1]) / 2, (spot.box[2] + spot.box[3]) / 2]
      return (
        <>
          {leaderLine(spot.leader)}
          <circle cx={cx} cy={cy} r={8} fill="#FFFFFF" stroke={INK.small} strokeWidth={1} />
          <text x={cx} y={cy + 3.5} textAnchor="middle" fontSize={10} fontWeight={600} fill={INK.small}>{spot.number}</text>
        </>
      )
    }
    const [name, amount] = labelLines(placed.node, base, format)
    const { box, anchor, two } = spot
    const x = anchor === 'start' ? box[0] : anchor === 'end' ? box[1] : (box[0] + box[1]) / 2
    const halo = { paintOrder: 'stroke' as const, stroke: INK.halo, strokeWidth: 3, strokeLinejoin: 'round' as const }
    return (
      <>
        {leaderLine(spot.leader)}
        {two ? (
          <text x={x} y={box[2] + SIZE.nameFont} textAnchor={anchor} fontSize={SIZE.nameFont} {...halo}>
            <tspan fontWeight={SIZE.nameWeight} fill={INK.name}>{name}</tspan>
            <tspan x={x} dy={SIZE.amountFont + 5} fontSize={SIZE.amountFont} fontWeight={500} fill={INK.amount} style={{ fontVariantNumeric: 'tabular-nums' }}>{amount}</tspan>
          </text>
        ) : (
          <text x={x} y={box[2] + SIZE.smallFont} textAnchor={anchor} fontSize={SIZE.smallFont} {...halo}>
            <tspan fill={INK.amount}>{name}</tspan>
            <tspan fill={INK.small} style={{ fontVariantNumeric: 'tabular-nums' }}>{`　${amount}`}</tspan>
          </text>
        )}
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
            </g>
          )
        })}
        {/* Names and circles above every bar's wider press area, so pressing one picks its own item (Codex PRC2-r1). */}
        {layout.nodes.map((placed) => (
          <g key={`name-${placed.node.id}`} opacity={kept && !kept.has(placed.node.id) ? DIM.bar : 1} style={{ cursor: 'pointer' }}
            onClick={() => choose(placed.node.id)}>
            {/* The whole name's box is pressed, its gaps too (Codex PRC2-r2). */}
            {(() => { const spot = spots.get(placed.node.id); return spot && spot.kind !== 'listed' && <rect x={spot.box[0]} y={spot.box[2]} width={spot.box[1] - spot.box[0]} height={spot.box[3] - spot.box[2]} fill="transparent" /> })()}
            {text(placed)}
          </g>
        ))}
      </svg>
      {circled.length > 0 && (
        <div className="sticky left-0 mt-1 text-[12px]" style={{ color: INK.small }}>
          <p>図の番号の項目（押すと図の棒が濃く残ります）：</p>
          <ul className="mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5">
            {circled.map(({ placed, number }) => {
              const [name, amount] = labelLines(placed.node, base, format)
              const look = lookOf(placed.node.id)
              const chosen = selected === placed.node.id
              return (
                <li key={placed.node.id}>
                  <button type="button" aria-pressed={chosen} onClick={() => choose(placed.node.id)}
                    className="inline-flex items-center gap-1.5 text-left focus-visible:outline focus-visible:outline-2">
                    <span aria-hidden className="inline-flex h-[17px] w-[17px] shrink-0 items-center justify-center rounded-full border bg-white text-[10px] font-semibold"
                      style={{ borderColor: INK.small, visibility: number == null ? 'hidden' : undefined }}>{number}</span>
                    <span aria-hidden className="inline-block h-[10px] w-[10px] shrink-0"
                      style={look.hatched ? { border: `1px solid ${COLOR[look.meaning]}`, background: `repeating-linear-gradient(45deg, ${COLOR[look.meaning]} 0 1.6px, #FFFFFF 1.6px 5px)` } : { background: COLOR[look.meaning] }} />
                    <span className="underline decoration-dotted underline-offset-2" style={{ color: chosen ? INK.selected : INK.name }}>{name}</span>
                    <span className="tabular-nums" style={{ color: INK.amount }}>{amount}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {diagram.aside.length > 0 && (
        <div className="sticky left-0 mt-1 text-[12px]" style={{ color: INK.small }}>
          <p>図に帯で描かない項目（押すと説明）：</p>
          {/* One item each, left-aligned: a long name that wraps stays left and no line holds only a separator. */}
          <ul className="mt-0.5 flex flex-wrap gap-x-4 gap-y-0.5">
            {diagram.aside.map((node) => {
              const [name, amount] = labelLines(node, base, format)
              return (
                <li key={node.id}>
                  <button type="button" aria-pressed={selected === node.id} onClick={() => choose(node.id)}
                    className="text-left underline decoration-dotted underline-offset-2 focus-visible:outline focus-visible:outline-2"
                    style={selected === node.id ? { color: INK.selected } : undefined}>
                    <span style={{ color: selected === node.id ? INK.selected : INK.name }}>{name}</span> <span className="tabular-nums" style={{ color: INK.amount }}>{amount}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
