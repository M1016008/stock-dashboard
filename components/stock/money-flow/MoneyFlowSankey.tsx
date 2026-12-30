'use client'

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { layoutWithLabels, placeLabels, type DrawnDiagram, type PlacedNode } from '@/lib/money-flow-layout'
import {
  CHOSEN_COLOR, flowTone, formatYen, labelLines, labelWidth, linkColor, MINUS_COLORS, MONEY_FLOW_THEME, screenOrder, TONE_COLORS,
  type AmountFormat, type FlowTone,
} from '@/lib/money-flow-view'

// Every color and size comes from MONEY_FLOW_THEME (lib/money-flow-view.ts), the one place to change them.
const { ink: INK, size: SIZE, band: BAND } = MONEY_FLOW_THEME
const LINE = SIZE.line

export function MoneyFlowSankey({ diagram, title, base, selected, onSelect, related, format = formatYen, minWidth = SIZE.minWidth, height = SIZE.height }: {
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
  const box = useRef<HTMLDivElement>(null)
  const [boxWidth, setBoxWidth] = useState(minWidth)
  useEffect(() => {
    const element = box.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setBoxWidth(Math.floor(entry.contentRect.width)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const hatch = `hatch-${useId().replace(/:/g, '')}`
  const width = Math.max(minWidth, boxWidth)

  const layout = useMemo(() => {
    const quiet = new Set(diagram.rests.filter((rest) => rest.reason === 'rounding').map((rest) => rest.id))
    return layoutWithLabels(screenOrder(diagram), { width, height, quiet, widthOf: (node) => labelWidth(labelLines(node, base, format)) })
  }, [diagram, width, height, base, format])
  const tones = useMemo(() => new Map<string, FlowTone>(diagram.nodes.map((node) => [node.id, flowTone(diagram.statement, node)])), [diagram])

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

  const fill = (placed: PlacedNode) => {
    if (selected === placed.node.id) return CHOSEN_COLOR
    const tone = tones.get(placed.node.id) ?? 'asset'
    return tone === 'minus' ? `url(#${hatch})` : TONE_COLORS[tone]
  }
  const stroke = (placed: PlacedNode) => (selected === placed.node.id ? CHOSEN_COLOR : tones.get(placed.node.id) === 'minus' ? MINUS_COLORS.stripe : 'none')
  const spots = placeLabels(layout.nodes, nw, (placed) => labelWidth(labelLines(placed.node, base, format)))
  // A label moved down past the last box makes the picture taller rather than being cut off.
  const tall = Math.ceil(Math.max(layout.height, ...[...spots.values()].map((spot) => spot.top + LINE + 8)))
  const text = (placed: PlacedNode) => {
    const spot = spots.get(placed.node.id)
    if (!spot) return null
    const [name, amount] = labelLines(placed.node, base, format)
    const { x, top, anchor, leader } = spot
    return (
      <>
        {leader && <line x1={leader.x} y1={leader.y} x2={x} y2={top - 12} stroke={INK.leader} strokeWidth={0.75} />}
        <text x={x} y={top} textAnchor={anchor} fontSize={SIZE.name} paintOrder="stroke" stroke={INK.halo} strokeWidth={3} strokeLinejoin="round">
          <tspan fontWeight={SIZE.nameWeight} fill={INK.text}>{name}</tspan>
          <tspan x={x} dy={LINE} fontSize={SIZE.amount} fontWeight={SIZE.amountWeight} fill={INK.amount} style={{ fontVariantNumeric: 'tabular-nums' }}>{amount}</tspan>
        </text>
      </>
    )
  }

  return (
    <div ref={box} className="overflow-x-auto" onKeyDown={(event) => keys(event)}>
      {boxWidth < minWidth && <p className="sticky left-0 mb-1 text-[11px] text-[var(--color-text-tertiary)]">図は横に動かすと全体が見えます（文字は縮めていません）</p>}
      <svg width={layout.width} height={tall} viewBox={`0 0 ${layout.width} ${tall}`} role="group" aria-label={title}
        style={{ display: 'block', fontFamily: 'Inter, "Noto Sans JP", sans-serif' }}>
        <defs>
          <pattern id={hatch} width={MINUS_COLORS.size} height={MINUS_COLORS.size} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width={MINUS_COLORS.size} height={MINUS_COLORS.size} fill={MINUS_COLORS.fill} />
            <rect width={MINUS_COLORS.line} height={MINUS_COLORS.size} fill={MINUS_COLORS.stripe} />
          </pattern>
        </defs>
        {layout.links.map((placed) => {
          const { x0, x1, y0, y1, width: band } = placed
          const middle = (x0 + x1) / 2
          const touches = kept && (placed.link.from === selected || placed.link.to === selected)
          const dim = kept && !(kept.has(placed.link.from) && kept.has(placed.link.to))
          return (
            <path key={`${placed.link.from}>${placed.link.to}`} fill={touches ? CHOSEN_COLOR : linkColor(placed.link, tones)} fillOpacity={dim ? BAND.faded : touches ? BAND.chosen : BAND.opacity}
              d={`M${x0} ${y0}C${middle} ${y0} ${middle} ${y1} ${x1} ${y1}V${y1 + band}C${middle} ${y1 + band} ${middle} ${y0 + band} ${x0} ${y0 + band}Z`} />
          )
        })}
        {layout.nodes.map((placed) => {
          const [name, amount] = labelLines(placed.node, base, format)
          return (
            <g key={placed.node.id} role="button" tabIndex={0} aria-pressed={selected === placed.node.id} aria-label={`${name} ${amount}`}
              opacity={kept && !kept.has(placed.node.id) ? MONEY_FLOW_THEME.faded : 1} style={{ cursor: 'pointer', outlineOffset: 2 }}
              onClick={() => choose(placed.node.id)} onKeyDown={(event) => keys(event, placed.node.id)}>
              <rect x={placed.x - 6} y={placed.y - 4} width={nw + 12} height={placed.height + 8} fill="transparent" />
              <rect x={placed.x} y={placed.y} width={nw} height={placed.height} fill={fill(placed)} stroke={stroke(placed)}
                strokeWidth={selected === placed.node.id ? 1.5 : 0.75} />
              {text(placed)}
            </g>
          )
        })}
      </svg>
      {diagram.aside.length > 0 && (
        <p className="sticky left-0 mt-1 text-[12px]" style={{ color: INK.note }}>
          図に帯で描かない項目（押すと説明）：
          {diagram.aside.map((node, index) => {
            const [name, amount] = labelLines(node, base, format)
            return (
              <span key={node.id} className="whitespace-nowrap">{index > 0 ? '、' : ''}
                <button type="button" aria-pressed={selected === node.id} onClick={() => choose(node.id)}
                  className="underline decoration-dotted underline-offset-2 focus-visible:outline focus-visible:outline-2"
                  style={selected === node.id ? { color: CHOSEN_COLOR } : undefined}>
                  <span style={{ color: selected === node.id ? CHOSEN_COLOR : INK.text }}>{name}</span> <span className="tabular-nums" style={{ color: INK.amount }}>{amount}</span>
                </button>
              </span>
            )
          })}
        </p>
      )}
    </div>
  )
}
