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
  /** Room kept above a node for its name (a name that found no place, given room and laid out again). */
  room?: ReadonlyMap<string, number>
}

export function layoutSankey(diagram: Pick<DrawnDiagram, 'nodes' | 'links'>, options: SankeyOptions): SankeyLayout | null {
  const { width, nodeWidth = 14, gap = 34 } = options
  const margin = options.margin ?? { top: 40, right: 180, bottom: 40, left: 140 }
  const quiet = options.quiet ?? new Set<string>()
  const room = (index: number) => options.room?.get(diagram.nodes[index].id) ?? 0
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

  // A column of deductions only (自己株式 right of 利益剰余金) starts level with what gives to its first node.
  const takersOf = (list: number[]) => list.length > 0 && list.every((index) => ins[index].length > 0 && ins[index].every((link) => links[link].deduction))
  // Room for a name: never on the balance sheet's two sides (they stand against each other, Codex PRC2-r1), nor above
  // the first node of a column set level with another.
  const roomAt = (at: number, place: number) => {
    const index = members[at][place]
    if (tight.has(index)) return 0
    return place > 0 || !((attached.has(at) && at > 0) || takersOf(members[at])) ? room(index) : 0
  }
  const tallest = options.height - margin.top - margin.bottom
  const spaces = members.map((list, at) => list.slice(1).reduce((sum, index, place) => sum + space(list[place], index), 0) + list.reduce((sum, _, place) => sum + roomAt(at, place), 0))
  const sums = members.map((list) => list.reduce((sum, index) => sum + nodes[index].flow, 0))
  const scale = Math.min(...sums.map((sum, at) => (sum > 0 ? Math.max(tallest - spaces[at], tallest / 3) / sum : Infinity)))
  if (!Number.isFinite(scale) || scale <= 0) return null
  const height = nodes.map((node) => Math.max(1, node.flow * scale))
  const y = nodes.map(() => 0)
  for (let at = 0; at < columns; at += 1) {
    const list = members[at]
    const total = list.reduce((sum, index) => sum + height[index], 0) + spaces[at]
    const anchor = attached.has(at) && at > 0 ? (members[at - 1].find((index) => tight.has(index) && list.some((other) => tight.has(other))) ?? members[at - 1][0]) : null
    // A column taller than the room starts at the top; the picture grows downward (its labels are not cut off above).
    const takers = takersOf(list)
    // Not below the room, nor below what the columns before it reach (room given to names makes those taller).
    const reach = Math.max(margin.top + tallest, ...members.slice(0, at).flat().map((index) => y[index] + height[index]))
    const lowest = Math.max(margin.top, reach - total)
    let top = anchor != null ? y[anchor]
      : takers ? Math.max(margin.top, Math.min(y[ends[ins[list[0]][0]][0]], lowest))
        : margin.top + Math.max(0, (tallest - total) / 2)
    list.forEach((index, place) => {
      if (place > 0) top += space(list[place - 1], index)
      top += roomAt(at, place)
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
 * The layout as the screen draws it: the first and last columns' names stand outside the bars, so the margins are as
 * wide as the widest of them (widthOf: a name's width in pixels), at most sideMax (⑤'s sideMarginMax).
 */
export function layoutWithLabels(diagram: Pick<DrawnDiagram, 'nodes' | 'links'>, options: SankeyOptions & { widthOf: (node: FlowNode) => number; sideMax?: number }) {
  const first = layoutSankey(diagram, options)
  if (!first) return null
  const side = (place: 'left' | 'right') => Math.min(options.sideMax ?? Infinity,
    Math.max(60, ...first.nodes.filter((node) => node.label?.side === place).map((node) => options.widthOf(node.node) + 12)))
  return layoutSankey(diagram, { ...options, margin: { top: 40, bottom: 40, left: side('left'), right: side('right') } })
}

/** The sizes the names are placed with (MONEY_FLOW_LOOK.desktop or .phone). */
export interface NameSizes { bar: number; nameFont: number; amountFont: number; smallFont: number; twoLineMinHeight: number; labelPad: number; leaderMax: number }
/** A box: left, right, top, bottom. */
export type Box = [number, number, number, number]
/**
 * Where an item's name goes. A name: two lines (name, then amount and share) or one small line, anchored at `anchor`
 * in its box. A circle: a number (17px) that the list under the diagram explains. Listed: no place even for a circle
 * (in the list, without a number). leader: the thin line back to the bar, when moved away from it.
 */
export type NameSpot =
  | { kind: 'name'; box: Box; two: boolean; anchor: 'start' | 'middle' | 'end'; leader?: Box }
  | { kind: 'circle'; box: Box; number: number; leader?: Box }
  | { kind: 'listed' }
export const CIRCLE = 17
/** Whether a line (x1, y1, x2, y2) meets a box (left, right, top, bottom): Liang–Barsky clipping. */
function hits(line: Box, box: Box): boolean {
  const [x1, y1, x2, y2] = line
  let low = 0, high = 1
  for (const [p, q] of [[x1 - x2, x1 - box[0]], [x2 - x1, box[1] - x1], [y1 - y2, y1 - box[2]], [y2 - y1, box[3] - y1]]) {
    if (p === 0) { if (q < 0) return false; continue }
    const t = q / p
    if (p < 0) low = Math.max(low, t)
    else high = Math.min(high, t)
    if (low > high) return false
  }
  return true
}
/** How far apart two boxes are (0 when they touch or meet). */
const apart = (a: Box, b: Box) => Math.hypot(Math.max(0, b[0] - a[1], a[0] - b[1]), Math.max(0, b[2] - a[3], a[2] - b[3]))
export const nameHeight = (sizes: NameSizes, two: boolean) => (two ? sizes.nameFont + sizes.amountFont + 7 : sizes.smallFont + 5)

/**
 * The bands as points of the cubic curve the screen draws: x, the top and the bottom edge. 40 steps as in the mock, or
 * more for a long or steep band, so that no step goes further than 2px (a corner of a name could sit between two).
 */
function bandPoints(link: PlacedLink): Array<[number, number, number]> {
  const middle = (link.x0 + link.x1) / 2
  const steps = Math.max(40, Math.ceil((1.5 * Math.abs(link.x1 - link.x0) + 1.5 * Math.abs(link.y1 - link.y0)) / 2))
  return Array.from({ length: steps + 1 }, (_, step) => {
    const t = step / steps, u = 1 - t
    const x = u * u * u * link.x0 + 3 * u * t * (u * middle + t * middle) + t * t * t * link.x1
    const y = u * u * (u + 3 * t) * link.y0 + t * t * (3 * u + t) * link.y1
    return [x, y, y + link.width]
  })
}

/**
 * Where each name goes (⑤'s mock of 2026-12-31, chapter 4): the larger items first, each in the first place that covers
 * no bar, no band (its curve in 40 steps) and nothing placed before it, names and circles alike.
 * 1. The first column beside the bar on the left, the last on the right, up or down by at most leaderMax;
 * 2. above or below the bar, centred on it or level with its right or left edge, 0, 8, 16, 26 or 38px away;
 * 3. the other sides; then all again with a large item's two lines as one;
 * 4. else a numbered circle: right or left of the bar (up or down to 72px), above, below, else the nearest free place
 *    within 120px in 4px steps. Never a circle that covers anything: an item with no place at all is listed only.
 * The names of 端数 (quiet) are not drawn.
 */
export function placeNames(layout: SankeyLayout, sizes: NameSizes, widthOf: (node: FlowNode, two: boolean) => number, quiet: ReadonlySet<string> = new Set()): Map<string, NameSpot> {
  const nw = layout.nodeWidth
  const bars: Box[] = layout.nodes.map((placed) => [placed.x - 2, placed.x + nw + 2, placed.y - 2, placed.y + placed.height + 2])
  const bands = layout.links.map(bandPoints)
  const taken: Box[] = []
  // The thin lines drawn so far: a name or circle placed later covers none (Codex PRC2-r2).
  const lines: Box[] = []
  const clear = (box: Box) => lines.every((line) => !hits(line, box)) && box[0] >= 0 && box[1] <= layout.width && box[2] >= 0 && box[3] <= layout.height + 14
    && !bars.some((bar) => box[0] < bar[1] && bar[0] < box[1] && box[2] < bar[3] && bar[2] < box[3])
    && !taken.some((other) => box[0] < other[1] + 4 && other[0] < box[1] + 4 && box[2] < other[3] + 2 && other[2] < box[3] + 2)
  const offBands = (box: Box) => !bands.some((points) => points.some(([x, top, bottom]) => x >= box[0] - 1 && x <= box[1] + 1 && bottom + 1 > box[2] && top - 1 < box[3]))
  const free = (box: Box) => clear(box) && offBands(box)
  const into = new Set(layout.links.map((placed) => placed.link.to))
  const from = new Set(layout.links.map((placed) => placed.link.from))
  const spots = new Map<string, NameSpot>()
  let number = 0
  for (const placed of [...layout.nodes].sort((a, b) => b.height - a.height || a.column - b.column || a.y - b.y)) {
    const { node, x, y, height } = placed
    if (quiet.has(node.id)) continue
    const middle = y + height / 2
    const first = !into.has(node.id), last = !from.has(node.id)
    type Try = { box: Box; two: boolean; anchor: 'start' | 'middle' | 'end'; leader?: Box }
    const tries: Try[] = []
    const side = (left: boolean, two: boolean) => {
      const width = widthOf(node, two), tall = nameHeight(sizes, two)
      for (const dy of [0, -6, 6, -12, 12, -18, 18, -26, 26, -34, 34, -44, 44, -56, 56, -60, 60]) {
        if (Math.abs(dy) > sizes.leaderMax) continue
        const at = left ? x - sizes.labelPad - width : x + nw + sizes.labelPad
        const box: Box = [at, at + width, middle - tall / 2 + dy, middle + tall / 2 + dy]
        const level = middle + dy
        const away = Math.abs(dy) > height / 2 + 1
        tries.push({ box, two, anchor: left ? 'end' : 'start',
          leader: away ? [left ? x - 1 : x + nw + 1, Math.max(y, Math.min(y + height, level)), left ? box[1] + 1 : box[0] - 1, level] : undefined })
      }
    }
    const vertical = (two: boolean) => {
      const width = widthOf(node, two), tall = nameHeight(sizes, two)
      for (const lift of [0, 8, 16, 26, 38]) {
        for (const [at, anchor] of [[x + nw / 2 - width / 2, 'middle'], [x + nw - width, 'end'], [x, 'start']] as const) {
          const above: Box = [at, at + width, y - tall - 3 - lift, y - 3 - lift]
          const below: Box = [at, at + width, y + height + 3 + lift, y + height + 3 + lift + tall]
          tries.push({ box: above, two, anchor, leader: lift > 0 ? [x + nw / 2, y - 1, x + nw / 2, above[3] + 1] : undefined })
          tries.push({ box: below, two, anchor, leader: lift > 0 ? [x + nw / 2, y + height + 1, x + nw / 2, below[2] - 1] : undefined })
        }
      }
    }
    const all = (two: boolean) => {
      if (first) side(true, two)
      if (last) side(false, two)
      vertical(two)
      if (!first) side(true, two)
      if (!last) side(false, two)
    }
    const two = height >= sizes.twoLineMinHeight
    all(two)
    if (two) all(false)
    // A name with no line back to its bar is nearer to its own bar than to any other (owner 12/31: a name between
    // two bars must not read as the other's).
    const own: Box = [x, x + nw, y, y + height]
    const nearest = (box: Box) => layout.nodes.every((other) => other === placed || apart(box, [other.x, other.x + nw, other.y, other.y + other.height]) >= apart(box, own))
    // First a place off the bands (the mock's rule); else a place over a band, the name on its white halo, before a
    // circle (owner 12/31: no more names off the diagram than #247's 447 of 10,385 at 860px; off the bands only, 2,039).
    // A thin line back crosses no other bar and no name placed before (Codex PRC2-r1: it would point to another).
    const crossesNothing = (line: Box) => layout.nodes.every((other) => other === placed || !hits(line, [other.x - 0.5, other.x + nw + 0.5, other.y - 0.5, other.y + other.height + 0.5]))
      && taken.every((box) => !hits(line, box))
    const fits = (candidate: Try) => (candidate.leader != null ? crossesNothing(candidate.leader) : nearest(candidate.box))
    // Over a band, a name never reaches over or under another column's bar within 24px (owner 12/31, 4005 C/F at 390:
    // between two bars it reads as theirs); that one becomes a circle.
    const inLane = (box: Box) => layout.nodes.every((other) => other.column === placed.column || box[1] <= other.x || other.x + nw <= box[0]
      || box[3] + 24 <= other.y || other.y + other.height + 24 <= box[2])
    const found = tries.find((candidate) => free(candidate.box) && fits(candidate))
      ?? tries.find((candidate) => clear(candidate.box) && fits(candidate) && inLane(candidate.box))
    if (found) {
      spots.set(node.id, { kind: 'name', ...found })
      taken.push(found.box)
      if (found.leader) lines.push(found.leader)
      continue
    }
    const circle = (left: number, top: number): Box => [left, left + CIRCLE, top, top + CIRCLE]
    const near: Box[] = []
    for (const dy of [0, -10, 10, -20, 20, -30, 30, -42, 42, -56, 56, -72, 72]) {
      near.push(circle(x + nw + 3, middle - CIRCLE / 2 + dy), circle(x - 3 - CIRCLE, middle - CIRCLE / 2 + dy))
    }
    near.push(circle(x + nw / 2 - CIRCLE / 2, y - 20), circle(x + nw / 2 - CIRCLE / 2, y + height + 3))
    const leaderOf = (spot: Box): Box | undefined => {
      const centre: [number, number] = [(spot[0] + spot[1]) / 2, (spot[2] + spot[3]) / 2]
      const touches = spot[0] <= x + nw + 4 && spot[1] >= x - 4 && spot[2] <= y + height + 4 && spot[3] >= y - 4 && nearest(spot)
      const edge = centre[0] < x ? x - 1 : centre[0] > x + nw ? x + nw + 1 : x + nw / 2
      return touches ? undefined : [edge, Math.max(y, Math.min(y + height, centre[1])), centre[0], centre[1]]
    }
    const usable = (spot: Box) => { if (!free(spot)) return false; const line = leaderOf(spot); return !line || crossesNothing(line) }
    let spot = near.find(usable)
    if (!spot) {
      let best: { box: Box; far: number } | null = null
      for (let dx = -120; dx <= 120; dx += 4) {
        for (let dy = -120; dy <= 120; dy += 4) {
          const box = circle(x + nw / 2 - CIRCLE / 2 + dx, middle - CIRCLE / 2 + dy)
          const far = dx * dx + dy * dy
          if ((!best || far < best.far) && usable(box)) best = { box, far }
        }
      }
      spot = best?.box
    }
    if (!spot) { spots.set(node.id, { kind: 'listed' }); continue }
    number += 1
    taken.push(spot)
    const line = leaderOf(spot)
    if (line) lines.push(line)
    spots.set(node.id, { kind: 'circle', box: spot, number, leader: line })
  }
  return spots
}

/**
 * The layout and the names together, as the screen draws them: an item of 6px or more that got no name is given
 * room above it for one, and all is laid out again (3 times at most, 90px at most for one item; chapter 4, item 5).
 */
export function layoutNamed(diagram: Pick<DrawnDiagram, 'nodes' | 'links'>, options: SankeyOptions & { sizes: NameSizes; sideMax?: number; widthOf: (node: FlowNode, two: boolean) => number }) {
  const room = new Map<string, number>()
  let result: { layout: SankeyLayout; spots: Map<string, NameSpot> } | null = null
  for (let round = 0; round < 4; round += 1) {
    const layout = layoutWithLabels(diagram, { ...options, room, widthOf: (node) => options.widthOf(node, true) })
    if (!layout) return result
    const spots = placeNames(layout, options.sizes, options.widthOf, options.quiet)
    result = { layout, spots }
    const missed = layout.nodes.filter((placed) => (spots.get(placed.node.id)?.kind ?? 'name') !== 'name' && placed.height >= 6 && (room.get(placed.node.id) ?? 0) < 90)
    if (missed.length === 0 || round === 3) break
    for (const placed of missed) room.set(placed.node.id, (room.get(placed.node.id) ?? 0) + nameHeight(options.sizes, placed.height >= options.sizes.twoLineMinHeight) + 8)
  }
  return result
}
