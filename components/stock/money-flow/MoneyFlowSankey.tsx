'use client'

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { layoutWithLabels, placeLabels, type DrawnDiagram, type PlacedNode } from '@/lib/money-flow-layout'
import { CHOSEN_COLOR, flowTone, labelLines, labelWidth, linkColor, MINUS_COLORS, screenOrder, TONE_COLORS, type FlowTone } from '@/lib/money-flow-view'

// The mock's colors (owner decision 2026-12-28; lib/money-flow-view.ts): no stock-price red or blue. Amounts in a
// darker ink than before (owner, the same day).
const INK = { text: '#1F2937', amount: '#374151', leader: '#94A3B8', note: '#5B6675' }
const LINE = 14

export function MoneyFlowSankey({ diagram, title, base, selected, onSelect, related, minWidth = 860, height = 440 }: {
  diagram: DrawnDiagram
  title: string
  /** What the shares are of: sales, or total assets on the balance sheet. */
  base: number | null
  selected: string | null
  onSelect: (id: string | null) => void
  /** The items kept when one is chosen (the three statements' relations); the chosen one's neighbours if left out. */
  related?: ReadonlySet<string>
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
    return layoutWithLabels(screenOrder(diagram), { width, height, quiet, widthOf: (node) => labelWidth(labelLines(node, base)) })
  }, [diagram, width, height, base])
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
  const spots = placeLabels(layout.nodes, nw, (placed) => labelWidth(labelLines(placed.node, base)))
  // A label moved down past the last box makes the picture taller rather than being cut off.
  const tall = Math.ceil(Math.max(layout.height, ...[...spots.values()].map((spot) => spot.top + LINE + 8)))
  const text = (placed: PlacedNode) => {
    const spot = spots.get(placed.node.id)
    if (!spot) return null
    const [name, amount] = labelLines(placed.node, base)
    const { x, top, anchor, leader } = spot
    return (
      <>
        {leader && <line x1={leader.x} y1={leader.y} x2={x} y2={top - 12} stroke={INK.leader} strokeWidth={0.75} />}
        <text x={x} y={top} textAnchor={anchor} fontSize={12} paintOrder="stroke" stroke="#FFFFFF" strokeWidth={3} strokeLinejoin="round">
          <tspan fontWeight={600} fill={INK.text}>{name}</tspan>
          <tspan x={x} dy={LINE} fontSize={11} fontWeight={500} fill={INK.amount} style={{ fontVariantNumeric: 'tabular-nums' }}>{amount}</tspan>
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
          <pattern id={hatch} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width={6} height={6} fill={MINUS_COLORS.fill} />
            <rect width={3} height={6} fill={MINUS_COLORS.stripe} />
          </pattern>
        </defs>
        {layout.links.map((placed) => {
          const { x0, x1, y0, y1, width: band } = placed
          const middle = (x0 + x1) / 2
          const touches = kept && (placed.link.from === selected || placed.link.to === selected)
          const dim = kept && !(kept.has(placed.link.from) && kept.has(placed.link.to))
          return (
            <path key={`${placed.link.from}>${placed.link.to}`} fill={touches ? CHOSEN_COLOR : linkColor(placed.link, tones)} fillOpacity={dim ? 0.1 : touches ? 0.35 : 0.32}
              d={`M${x0} ${y0}C${middle} ${y0} ${middle} ${y1} ${x1} ${y1}V${y1 + band}C${middle} ${y1 + band} ${middle} ${y0 + band} ${x0} ${y0 + band}Z`} />
          )
        })}
        {layout.nodes.map((placed) => {
          const [name, amount] = labelLines(placed.node, base)
          return (
            <g key={placed.node.id} role="button" tabIndex={0} aria-pressed={selected === placed.node.id} aria-label={`${name} ${amount}`}
              opacity={kept && !kept.has(placed.node.id) ? 0.3 : 1} style={{ cursor: 'pointer', outlineOffset: 2 }}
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
          図に帯で描かない項目：
          {diagram.aside.map((node, index) => {
            const [name, amount] = labelLines(node, base)
            return <span key={node.id} className="whitespace-nowrap">{index > 0 ? '、' : ''}<span style={{ color: INK.text }}>{name}</span> <span className="tabular-nums" style={{ color: INK.amount }}>{amount}</span></span>
          })}
        </p>
      )}
    </div>
  )
}
