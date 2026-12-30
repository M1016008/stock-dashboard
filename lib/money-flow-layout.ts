import type { FlowDiagram, FlowLink, FlowNode } from '@/lib/money-flow-diagrams'

/**
 * Where the money-flow diagrams' boxes and bands go (PR-C). recharts' Sankey cannot keep them: it puts every node that
 * nothing flows into in the first column (an operating loss, 債務超過 and 自己株式 would stand among the assets) and has
 * no way to set the balance sheet's two sides against each other. So:
 * - a node stands one column right of the furthest node flowing into it; a node nothing flows into stands just left of
 *   the nearest node it flows into along with others, counting first the nodes that something else also flows into
 *   (an item that only gives to a deduction, 資本剰余金, stands with the other parts of its total, not at the far left);
 * - the liabilities and net assets stand against the total assets (the links marked balance, not drawn), and a second
 *   graph (資産の回転's sales) against the first one's last column, top to top, to compare their sizes; a graph of
 *   deductions only (資本金など → 累積損失 under 債務超過, which feeds nothing) stands under the liabilities, in the
 *   columns right of them, as in the mock;
 * - in a column the nodes keep the order the API gives (the statement's), never sorted by size.
 * Browser-safe: no DB, no React.
 */

export type DrawnDiagram = Extract<FlowDiagram, { ok: true }>
export type LabelPlace = { side: 'left' | 'right' | 'above' | 'below'; anchor: 'start' | 'middle' | 'end' }
export interface PlacedNode {
  node: FlowNode; column: number; x: number; y: number; height: number; label: LabelPlace | null
  /** One of the balance sheet's two sides set against each other (総資産・負債・純資産・債務超過). */
  balance: boolean
}
export interface PlacedLink { link: FlowLink; x0: number; x1: number; y0: number; y1: number; width: number }
export interface SankeyLayout { width: number; height: number; nodeWidth: number; nodes: PlacedNode[]; links: PlacedLink[] }
export interface SankeyOptions {
  width: number
  height: number
  nodeWidth?: number
  /** Between two nodes of a column: room for the two lines of a label. */
  gap?: number
  margin?: { top: number; right: number; bottom: number; left: number }
  /** Nodes drawn without a name (端数): a small gap before them and no label. */
  quiet?: ReadonlySet<string>
}

export function layoutSankey(diagram: Pick<DrawnDiagram, 'nodes' | 'links'>, options: SankeyOptions): SankeyLayout | null {
  const { width, nodeWidth = 14, gap = 34 } = options
  const margin = options.margin ?? { top: 40, right: 180, bottom: 40, left: 140 }
  const quiet = options.quiet ?? new Set<string>()
  const { nodes, links } = diagram
  const at = new Map(nodes.map((node, index) => [node.id, index]))
  if (links.some((link) => !at.has(link.from) || !at.has(link.to))) return null
  const ends = links.map((link) => [at.get(link.from)!, at.get(link.to)!] as const)
  const outs = nodes.map(() => [] as number[])
  const ins = nodes.map(() => [] as number[])
  ends.forEach(([from, to], index) => { outs[from].push(index); ins[to].push(index) })

  // The longest path from a node nothing flows into, in Kahn's order (a cycle draws nothing).
  const depth = nodes.map(() => 0)
  const waiting = ins.map((list) => list.length)
  const order = nodes.map((_, index) => index).filter((index) => waiting[index] === 0)
  for (let next = 0; next < order.length; next += 1) {
    for (const link of outs[order[next]]) {
      const to = ends[link][1]
      depth[to] = Math.max(depth[to], depth[order[next]] + 1)
      if ((waiting[to] -= 1) === 0) order.push(to)
    }
  }
  if (order.length !== nodes.length) return null
  // A node nothing flows into stands just left of the nearest node it flows into along with others (a rest only it
  // flows into, 端数 of 特別利益, then follows it rather than holding it in the first column); then the paths again.
  // Moving one such node can move what another goes to (営業収入 moves 営業利益, which 営業外収益 goes beside): again
  // until nothing moves.
  const fedFromInside = (to: number) => ins[to].some((link) => ins[ends[link][0]].length > 0)
  for (let round = 0; round <= nodes.length; round += 1) {
    const start = nodes.map(() => 0)
    for (const index of order) {
      const shared = outs[index].map((link) => ends[link][1]).filter((to) => ins[to].length > 1)
      const inside = shared.filter(fedFromInside)
      const targets = inside.length > 0 ? inside : shared
      if (ins[index].length === 0 && targets.length > 0) start[index] = Math.min(...targets.map((to) => depth[to])) - 1
    }
    for (const index of order) for (const link of outs[index]) start[ends[link][1]] = Math.max(start[ends[link][1]], start[index] + 1)
    if (start.every((value, index) => value === depth[index])) break
    depth.splice(0, depth.length, ...start)
  }

  // Graphs not linked to each other go side by side, each next one against the last column of the one before.
  const root = nodes.map((_, index) => index)
  const find = (index: number): number => (root[index] === index ? index : (root[index] = find(root[index])))
  for (const [from, to] of ends) root[find(from)] = find(to)
  const column = nodes.map(() => 0)
  const attached = new Set<number>()
  let offset = 0
  const groups = [...new Set(nodes.map((_, index) => find(index)))].map((group) => nodes.map((_, index) => index).filter((index) => find(index) === group))
  const deductionsOnly = (members: number[]) => ends.some(([from]) => members.includes(from)) &&
    ends.every(([from], link) => !members.includes(from) || links[link].deduction)
  for (const members of groups.filter((list) => !deductionsOnly(list))) {
    if (offset > 0) attached.add(offset)
    for (const index of members) column[index] = offset + depth[index]
    offset += Math.max(...members.map((index) => depth[index])) + 1
  }
  const balanced = ends.filter((_, link) => links[link].balance).map(([, to]) => column[to])
  for (const members of groups.filter(deductionsOnly)) {
    const first = balanced.length > 0 ? Math.max(...balanced) + 1 : offset
    for (const index of members) column[index] = first + depth[index] - Math.min(...members.map((other) => depth[other]))
    offset = Math.max(offset, ...members.map((index) => column[index] + 1))
  }
  const tight = new Set<number>()
  links.forEach((link, index) => {
    if (!link.balance) return
    tight.add(ends[index][0]).add(ends[index][1])
    attached.add(column[ends[index][1]])
  })
  const columns = offset
  const members = Array.from({ length: columns }, (_, at) => nodes.map((_, index) => index).filter((index) => column[index] === at))
  const space = (before: number, after: number) => (tight.has(before) && tight.has(after) ? 0 : quiet.has(nodes[after].id) ? 3 : gap)

  const free = Math.max(1, columns - 1 - [...attached].filter((at) => at > 0).length)
  const step = (width - margin.left - margin.right - columns * nodeWidth) / free
  const xs: number[] = []
  for (let at = 0; at < columns; at += 1) xs.push(at === 0 ? margin.left : xs[at - 1] + nodeWidth + (attached.has(at) ? 0 : step))

  const room = options.height - margin.top - margin.bottom
  const spaces = members.map((list) => list.slice(1).reduce((sum, index, at) => sum + space(list[at], index), 0))
  const sums = members.map((list) => list.reduce((sum, index) => sum + nodes[index].flow, 0))
  const scale = Math.min(...sums.map((sum, at) => (sum > 0 ? Math.max(room - spaces[at], room / 3) / sum : Infinity)))
  if (!Number.isFinite(scale) || scale <= 0) return null
  const height = nodes.map((node) => Math.max(1, node.flow * scale))
  const y = nodes.map(() => 0)
  for (let at = 0; at < columns; at += 1) {
    const list = members[at]
    const total = list.reduce((sum, index) => sum + height[index], 0) + spaces[at]
    const anchor = attached.has(at) && at > 0 ? (members[at - 1].find((index) => tight.has(index) && list.some((other) => tight.has(other))) ?? members[at - 1][0]) : null
    // A column of deductions only (自己株式 right of 利益剰余金) starts level with what gives to its first node. A column
    // taller than the room starts at the top; the picture grows downward (its labels are not cut off above).
    const takers = list.length > 0 && list.every((index) => ins[index].length > 0 && ins[index].every((link) => links[link].deduction))
    const lowest = margin.top + Math.max(0, room - total)
    let top = anchor != null ? y[anchor]
      : takers ? Math.max(margin.top, Math.min(y[ends[ins[list[0]][0]][0]], lowest))
        : margin.top + Math.max(0, (room - total) / 2)
    list.forEach((index, place) => {
      if (place > 0) top += space(list[place - 1], index)
      y[index] = top
      top += height[index]
    })
  }

  const placedLinks: PlacedLink[] = links.map((link, index) => ({ link, x0: xs[column[ends[index][0]]] + nodeWidth, x1: xs[column[ends[index][1]]], y0: 0, y1: 0, width: link.value * scale }))
  nodes.forEach((_, index) => {
    let below = y[index]
    for (const link of [...outs[index]].sort((a, b) => y[ends[a][1]] - y[ends[b][1]] || column[ends[a][1]] - column[ends[b][1]])) {
      placedLinks[link].y0 = below
      below += placedLinks[link].width
    }
    below = y[index]
    for (const link of [...ins[index]].sort((a, b) => y[ends[a][0]] - y[ends[b][0]] || column[ends[a][0]] - column[ends[b][0]])) {
      placedLinks[link].y1 = below
      below += placedLinks[link].width
    }
  })

  const label = (index: number): LabelPlace | null => {
    const at = column[index]
    if (quiet.has(nodes[index].id)) return null
    if (at === 0) return { side: 'left', anchor: 'end' }
    if (at === columns - 1) return { side: 'right', anchor: 'start' }
    // Against a column set beside it (資産 and 負債), a label goes away from the other column's boxes.
    const level = (list: number[] = []) => list.some((other) => y[other] < y[index] + height[index] && y[index] < y[other] + height[other])
    const anchor = attached.has(at + 1) && level(members[at + 1]) ? 'end' : attached.has(at) && level(members[at - 1]) ? 'start' : 'middle'
    return { side: members[at][0] === index ? 'above' : 'below', anchor }
  }
  const placed = nodes.map((node, index) => ({
    node, column: column[index], x: xs[column[index]], y: y[index], height: height[index], label: label(index), balance: tight.has(index),
  }))
  const bottom = Math.max(...placed.map((node) => node.y + node.height))
  return {
    width, height: Math.max(options.height, bottom + margin.bottom), nodeWidth, nodes: placed,
    links: placedLinks.filter((link) => !link.link.balance),
  }
}

/**
 * The layout as the screen draws it: the first and last columns' labels stand outside the boxes, so the margins are as
 * wide as the widest of them (widthOf: a label's width in pixels).
 */
export function layoutWithLabels(diagram: Pick<DrawnDiagram, 'nodes' | 'links'>, options: SankeyOptions & { widthOf: (node: FlowNode) => number }) {
  const first = layoutSankey(diagram, options)
  if (!first) return null
  const side = (place: 'left' | 'right') => Math.max(60, ...first.nodes.filter((node) => node.label?.side === place).map((node) => options.widthOf(node.node) + 12))
  return layoutSankey(diagram, { ...options, margin: { top: 40, bottom: 40, left: side('left'), right: side('right') } })
}

/** The height of a label's two lines: the name, and the amount below it. */
const LINE = 14

/** top: the first line's baseline. leader: where a label moved away from its box points back to (the box's middle). */
export type LabelSpot = { x: number; top: number; anchor: 'start' | 'middle' | 'end'; leader?: { x: number; y: number }; listed?: true }
/**
 * Where each label goes: beside its box as the layout says; where it would cover another box or a label put before it
 * (columns close together, as on a balance sheet with 債務超過), on the box's other side or beside it, else moved down
 * until it is clear. The balance sheet's two sides choose first, then the larger boxes.
 * A label moved down never passes another box (it would read as that box's name, owner 2026-12-31): one that would is
 * `listed`, drawn in the list under the diagram instead.
 */
export function placeLabels(nodes: PlacedNode[], nw: number, widthOf: (node: PlacedNode) => number): Map<string, LabelSpot> {
  const spots = new Map<string, LabelSpot>()
  const boxes: Array<[number, number, number, number]> = []
  const rects = new Map(nodes.map((placed) => [placed.node.id, [placed.x, placed.x + nw, placed.y, placed.y + placed.height] as [number, number, number, number]]))
  const box = (spot: LabelSpot, width: number): [number, number, number, number] => {
    const left = spot.anchor === 'end' ? spot.x - width : spot.anchor === 'middle' ? spot.x - width / 2 : spot.x
    return [left, left + width, spot.top - 11, spot.top + LINE + 3]
  }
  const overlaps = (mine: number[], other: number[]) => mine[0] < other[1] && other[0] < mine[1] && mine[2] < other[3] && other[2] < mine[3]
  for (const placed of [...nodes].sort((a, b) => Number(b.balance) - Number(a.balance) || b.height - a.height || a.column - b.column || a.y - b.y)) {
    const place = placed.label
    if (!place) continue
    const covers = (mine: [number, number, number, number]) => boxes.find((other) => overlaps(mine, other))
      ?? [...rects].find(([id, rect]) => id !== placed.node.id && overlaps(mine, rect))?.[1]
    const width = widthOf(placed)
    const spot = (side: typeof place.side): LabelSpot => ({
      x: side === 'left' ? placed.x - 6 : side === 'right' ? placed.x + nw + 6
        : place.anchor === 'middle' ? placed.x + nw / 2 : place.anchor === 'start' ? placed.x + nw + 4 : placed.x - 4,
      top: side === 'above' ? placed.y - 8 - LINE : side === 'below' ? placed.y + placed.height + 13 : placed.y + placed.height / 2 - 3,
      anchor: side === 'left' ? 'end' : side === 'right' ? 'start' : place.anchor,
    })
    const beside = place.anchor === 'end' ? ['left' as const] : place.anchor === 'start' ? ['right' as const] : ['right' as const, 'left' as const]
    const tries = [spot(place.side), ...(place.side === 'above' || place.side === 'below' ? [spot(place.side === 'above' ? 'below' : 'above'), ...beside.map(spot)] : [])]
    let chosen = tries.find((candidate) => !covers(box(candidate, width))) ?? tries[0]
    for (let moves = 0, other = covers(box(chosen, width)); other && moves < nodes.length; moves += 1, other = covers(box(chosen, width))) {
      chosen = { ...chosen, top: other[3] + 11 + 2, leader: { x: placed.x + nw / 2, y: placed.y + placed.height / 2 } }
    }
    const passes = (spot: LabelSpot) => {
      const mine = box(spot, width)
      return [...rects].some(([id, rect]) => id !== placed.node.id && rect[0] < mine[1] && mine[0] < rect[1]
        // Down: a bar whose bottom edge lies between this bar's bottom and the name; up: whose top edge lies between
        // the name and this bar's top (a bar that only partly overlaps this one counts too, Codex PRC1-r3).
        && ((rect[3] > placed.y + placed.height + 0.5 && rect[3] <= mine[2] + 0.5) || (rect[2] < placed.y - 0.5 && rect[2] >= mine[3] - 0.5)))
    }
    if (chosen.leader && passes(chosen)) {
      // Moving up instead, under the same rule, before giving the name to the list.
      let up: LabelSpot = { ...tries[0], leader: { x: placed.x + nw / 2, y: placed.y + placed.height / 2 } }
      for (let moves = 0, other = covers(box(up, width)); other && moves < nodes.length; moves += 1, other = covers(box(up, width))) {
        up = { ...up, top: other[2] - LINE - 3 - 2 }
      }
      if (up.top - 11 >= 0 && !covers(box(up, width)) && !passes(up)) chosen = up
      else { spots.set(placed.node.id, { ...chosen, listed: true }); continue }
    }
    spots.set(placed.node.id, chosen)
    boxes.push(box(chosen, width))
  }
  return spots
}
