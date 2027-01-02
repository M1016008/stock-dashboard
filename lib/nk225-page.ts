// 日経平均の詳しいページ（/indices/nk225）の計算。画面と試験だけが使う（このページ専用。ほかの画面へ広げない）。
// 桁の順は STAGE_DISTRIBUTION_AXES と同じ 日A・日B・週A・週B・月A・月B。どの列も 1・2・3・4・5・6 の順に並べ、並べ替えない。
// 数えない銘柄（excluded）は図の外。桁が無い銘柄は、その列の「データなし」に入れる（柱の合計はどの列も同じ）。

export type StageDigits = readonly (number | null)[] // 6 つ。1〜6 以外は null
export interface Nk225Member {
  ticker: string
  name: string
  group: string // 60 分類（今の分類）。無ければ「分類なし」
  digits: StageDigits
  previousDigits: StageDigits | null
  excluded: boolean
  points: number | null // 寄与（円）。取り込みの前は null
  returnPct: number | null
}

// 画面に渡す 1 日ぶん（lib/server/nk225-page.ts が作る）。係数・除数・日経のファイルの中身は入れない
export interface Nk225Page {
  status: 'ok' | 'no_data'
  name: string
  date: string | null
  previousDate: string | null
  /** 取り込みの後だけ。前は null（画面は「準備中」） */
  index: { close: number; change: number; changePct: number } | null
  breakdownReady: boolean
  /** 寄与の読み方に要る注意（ホームの区切りと同じ文）。係数が古い・作り直しが残る・係数の一覧が要確認 */
  cautions: string[]
  members: Nk225Member[]
  sectors: SectorStrength[]
  sectorDays: number
  sources: { stagesAsOf: string | null; pricesAsOf: string | null; breakdownAsOf: string | null }
  notice: { rights: string; disclaimer: string }
}

export const NK225_DIGIT_LABELS = ['日A', '日B', '週A', '週B', '月A', '月B'] as const
export const NK225_PROVISIONAL_DIGITS = new Set([2, 3, 4, 5]) // 週・月は「暫定」
export type Nk225View = 'all' | 'a' | 'b'
export const NK225_VIEWS: Record<Nk225View, { label: string; digits: readonly number[] }> = {
  all: { label: '6 桁全部', digits: [0, 1, 2, 3, 4, 5] },
  a: { label: 'A だけ（短期）', digits: [0, 2, 4] },
  b: { label: 'B だけ（長期）', digits: [1, 3, 5] },
}
// 絞り込み。月と日を組む 2 つは、6 桁全部・A だけでは日A・月A、B だけでは日B・月B で見る
export const NK225_FILTERS = ['全部', '全部の桁が 1', '月が 1・日が 2・3・4', '月が 4・日が 5・6・1', '全部の桁が 4'] as const
export type Nk225FilterIndex = 0 | 1 | 2 | 3 | 4

export const stageOf = (value: unknown): number | null => {
  const stage = Number(value)
  return value != null && Number.isInteger(stage) && stage >= 1 && stage <= 6 ? stage : null
}

export function filterLabel(filter: Nk225FilterIndex, view: Nk225View): string {
  if (filter !== 2 && filter !== 3) return NK225_FILTERS[filter]
  const [day, month] = view === 'b' ? ['日B', '月B'] : ['日A', '月A']
  return filter === 2 ? `${month}が 1・${day}が 2・3・4` : `${month}が 4・${day}が 5・6・1`
}

export function matchesFilter(member: Nk225Member, filter: Nk225FilterIndex, view: Nk225View): boolean {
  if (filter === 0) return true
  const visible = NK225_VIEWS[view].digits.map((index) => member.digits[index])
  if (filter === 1) return visible.every((stage) => stage === 1)
  if (filter === 4) return visible.every((stage) => stage === 4)
  const [day, month] = view === 'b' ? [member.digits[1], member.digits[5]] : [member.digits[0], member.digits[4]]
  return filter === 2 ? month === 1 && [2, 3, 4].includes(day ?? 0) : month === 4 && [5, 6, 1].includes(day ?? 0)
}

/** 柱を押した選び。列（桁の番号）ごとに 1 つ。別の列は「かつ」。0 はデータなし */
export type Nk225Picks = ReadonlyMap<number, number>
export function togglePick(picks: Nk225Picks, digit: number, stage: number): Map<number, number> {
  const next = new Map(picks)
  if (next.get(digit) === stage) next.delete(digit)
  else next.set(digit, stage)
  return next
}
export function matchesPicks(member: Nk225Member, picks: Nk225Picks): boolean {
  for (const [digit, stage] of picks) if ((member.digits[digit] ?? 0) !== stage) return false
  return true
}

export interface FlowColumn { digit: number; counts: number[]; lit: number[] } // counts[0..5] はステージ 1〜6、counts[6] はデータなし
export interface FlowLink { from: number; to: number; count: number; lit: number } // from・to は 1〜6、7 はデータなし
export interface Flow { total: number; lit: number; columns: FlowColumn[]; links: FlowLink[][] } // links[i] は列 i → i+1

const slot = (stage: number | null) => (stage == null ? 6 : stage - 1)

/** 流れの図の数。数えない銘柄は入れない。lit は絞り込みと柱の選びに合う銘柄 */
export function buildFlow(members: readonly Nk225Member[], view: Nk225View | readonly number[], isLit: (member: Nk225Member) => boolean): Flow {
  const digits = typeof view === 'string' ? NK225_VIEWS[view].digits : view
  const counted = members.filter((member) => !member.excluded)
  const columns: FlowColumn[] = digits.map((digit) => ({ digit, counts: Array(7).fill(0), lit: Array(7).fill(0) }))
  const maps = digits.slice(1).map(() => new Map<number, FlowLink>())
  let lit = 0
  for (const member of counted) {
    const on = isLit(member)
    if (on) lit += 1
    digits.forEach((digit, i) => {
      const at = slot(member.digits[digit])
      columns[i].counts[at] += 1
      if (on) columns[i].lit[at] += 1
      if (i === 0) return
      const from = slot(member.digits[digits[i - 1]]) + 1
      const key = from * 10 + at + 1
      const link = maps[i - 1].get(key) ?? { from, to: at + 1, count: 0, lit: 0 }
      link.count += 1
      if (on) link.lit += 1
      maps[i - 1].set(key, link)
    })
  }
  // 出ていく帯は行き先の 1→6→なし、入る帯は元の 1→6→なし（描くときに並べる）。ここでは元・行き先の順で返す
  const links = maps.map((map) => [...map.values()].sort((a, b) => a.from - b.from || a.to - b.to))
  return { total: counted.length, lit, columns, links }
}

export const digitsKey = (digits: StageDigits, pick: readonly number[]) => pick.map((index) => digits[index] ?? 0).join('')

/** 多い桁の並び（見えている桁で。桁が全部そろう銘柄だけ） */
export function topPatterns(members: readonly Nk225Member[], pick: readonly number[], limit: number): { key: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const member of members) {
    if (member.excluded || pick.some((index) => member.digits[index] == null)) continue
    const key = digitsKey(member.digits, pick)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)).slice(0, limit)
}

/** 多い業種（lit の銘柄で）。groupSize はその業種の数える銘柄の数 */
export function topGroups(members: readonly Nk225Member[], lit: (member: Nk225Member) => boolean, limit: number) {
  const sizes = new Map<string, { count: number; size: number }>()
  for (const member of members) {
    if (member.excluded) continue
    const item = sizes.get(member.group) ?? { count: 0, size: 0 }
    item.size += 1
    if (lit(member)) item.count += 1
    sizes.set(member.group, item)
  }
  return [...sizes].map(([group, item]) => ({ group, ...item })).filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.group.localeCompare(b.group)).slice(0, limit)
}

export interface TopCode { key: string; count: number; previous: number | null }
/** 多い 6 桁：今日の数と前の日の数。6 桁がそろう銘柄だけ。skipped は入れなかった銘柄の数（数えない銘柄は別） */
export function topCodes(members: readonly Nk225Member[], limit: number): { codes: TopCode[]; counted: number; skipped: number; hasPrevious: boolean } {
  const all = [0, 1, 2, 3, 4, 5]
  const today = topPatterns(members, all, Number.MAX_SAFE_INTEGER)
  const withPrevious = members.filter((member) => member.previousDigits)
  const hasPrevious = withPrevious.length > 0
  const previous = new Map(topPatterns(withPrevious.map((member) => ({ ...member, digits: member.previousDigits! })), all, Number.MAX_SAFE_INTEGER)
    .map((item) => [item.key, item.count]))
  const counted = today.reduce((sum, item) => sum + item.count, 0)
  return {
    codes: today.slice(0, limit).map((item) => ({ ...item, previous: hasPrevious ? previous.get(item.key) ?? 0 : null })),
    counted, skipped: members.filter((member) => !member.excluded).length - counted, hasPrevious,
  }
}

export interface MoverSide { sum: number; top: { ticker: string; name: string; group: string; points: number; share: number }[] }
export interface Movers { up: number; down: number; flat: number; unpriced: number; total: number; upSide: MoverSide; downSide: MoverSide; net: number }
/** 誰が動かしたか。割合は、その向きの寄与の合計で割る（差し引きで割ると 100% をこえる日があるため） */
export function buildMovers(members: readonly Nk225Member[], limit = 5): Movers | null {
  const priced = members.filter((member) => member.points != null)
  if (priced.length === 0) return null
  const side = (sign: 1 | -1): MoverSide => {
    const list = priced.filter((member) => member.points! * sign > 0)
    const sum = list.reduce((total, member) => total + member.points!, 0)
    const top = [...list].sort((a, b) => (b.points! - a.points!) * sign || a.ticker.localeCompare(b.ticker)).slice(0, limit)
      .map((member) => ({ ticker: member.ticker, name: member.name, group: member.group, points: member.points!, share: sum === 0 ? 0 : member.points! / sum }))
    return { sum, top }
  }
  const upSide = side(1)
  const downSide = side(-1)
  return {
    up: priced.filter((member) => member.points! > 0).length,
    down: priced.filter((member) => member.points! < 0).length,
    flat: priced.filter((member) => member.points === 0).length,
    unpriced: members.length - priced.length, // 前の値が無く寄与を出せない銘柄（変わらずとは別）
    total: members.length, upSide, downSide, net: upSide.sum + downSide.sum,
  }
}

// ─── 業種の強さ（日A）：強さ ＝ ステージ 1 の割合 − ステージ 4 の割合（pt）。縦は今日、横はその日までの 1 年の平均 ───
export interface SectorStrength {
  group: string; members: number
  today: number | null; yearAvg: number | null; days: number
  monthAgo: { strength: number | null; yearAvg: number | null; date: string } | null
}
export const NK225_MONTH_BACK = 20 // 1 か月前 ＝ 20 営業日前

function yearAgo(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCFullYear(d.getUTCFullYear() - 1)
  return d.toISOString().slice(0, 10)
}

/** history は日付ごとの「銘柄 → 日A」。members は数える銘柄（数えない銘柄を除いた物）と業種 */
export function buildSectorStrength(
  history: ReadonlyMap<string, ReadonlyMap<string, number | null>>, groups: ReadonlyMap<string, string>, day: string,
): { sectors: SectorStrength[]; days: number } {
  const dates = [...history.keys()].filter((date) => date <= day).sort()
  const daily = new Map<string, Map<string, number | null>>() // 業種 → 日付 → 強さ
  for (const date of dates) {
    const sums = new Map<string, { s1: number; s4: number; valid: number }>()
    for (const [ticker, group] of groups) {
      const stage = stageOf(history.get(date)!.get(ticker))
      const item = sums.get(group) ?? { s1: 0, s4: 0, valid: 0 }
      if (stage != null) { item.valid += 1; if (stage === 1) item.s1 += 1; if (stage === 4) item.s4 += 1 }
      sums.set(group, item)
    }
    for (const [group, item] of sums) {
      const map = daily.get(group) ?? new Map()
      map.set(date, item.valid > 0 ? ((item.s1 - item.s4) / item.valid) * 100 : null)
      daily.set(group, map)
    }
  }
  const average = (series: Map<string, number | null>, until: string) => {
    const from = yearAgo(until)
    const values = [...series].filter(([date, value]) => date > from && date <= until && value != null).map(([, value]) => value!)
    return { avg: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null, days: values.length }
  }
  const monthDate = dates.length > NK225_MONTH_BACK && dates.at(-1) === day ? dates[dates.length - 1 - NK225_MONTH_BACK] : null
  const sizes = new Map<string, number>()
  for (const group of groups.values()) sizes.set(group, (sizes.get(group) ?? 0) + 1)
  const sectors = [...sizes].map(([group, members]) => {
    const series = daily.get(group) ?? new Map()
    const now = average(series, day)
    return {
      group, members, today: series.get(day) ?? null, yearAvg: now.avg, days: now.days,
      monthAgo: monthDate ? { strength: series.get(monthDate) ?? null, yearAvg: average(series, monthDate).avg, date: monthDate } : null,
    }
  }).sort((a, b) => (b.today ?? -Infinity) - (a.today ?? -Infinity) || a.group.localeCompare(b.group))
  const from = yearAgo(day)
  return { sectors, days: dates.filter((date) => date > from).length }
}

// ─── 流れの図の置き場所。どの列も上から 1〜6（＋データなし）。柱は上の細い帯（数に比例しない）と下の本体（数に比例） ───
export interface FlowBox { digit: number; slot: number; x: number; y: number; head: number; body: number; count: number; lit: number }
export interface FlowBand { from: FlowBox; to: FlowBox; y0: number; y1: number; thick: number; litThick: number; stage: number }
export interface FlowLayout { boxes: FlowBox[][]; bands: FlowBand[][]; barWidth: number; height: number }

export function layoutFlow(flow: Flow, size: { width: number; height: number; barWidth: number; head: number; gap: number; pad?: number }): FlowLayout {
  const n = flow.columns.length
  const pad = size.pad ?? 3 // 左右の端の柱の枠が切れないように
  const step = n > 1 ? (size.width - 2 * pad - size.barWidth) / (n - 1) : 0
  const slotsShown = (column: FlowColumn) => column.counts[6] > 0 ? 7 : 6
  const most = Math.max(...flow.columns.map(slotsShown))
  const extraGap = size.gap * 2 // 「データなし」は 6 から離す
  const scale = flow.total > 0 ? Math.max(0, size.height - most * (size.head + size.gap) - extraGap) / flow.total : 0
  const boxes = flow.columns.map((column, i) => {
    let y = 0
    return Array.from({ length: slotsShown(column) }, (_, slot) => {
      if (slot === 6) y += extraGap
      const box = { digit: column.digit, slot, x: pad + i * step, y, head: size.head, body: column.counts[slot] * scale, count: column.counts[slot], lit: column.lit[slot] }
      y += size.head + box.body + size.gap
      return box
    })
  })
  const bands = flow.links.map((links, i) => {
    const outUsed = new Map<number, number>()
    const inUsed = new Map<number, number>()
    // 出ていく帯は行き先の順、入る帯は元の順に重ねる
    const byTo = [...links].sort((a, b) => a.from - b.from || a.to - b.to)
    const out = new Map<FlowLink, number>()
    for (const link of byTo) {
      const used = outUsed.get(link.from) ?? 0
      out.set(link, used)
      outUsed.set(link.from, used + link.count * scale)
    }
    return [...links].sort((a, b) => a.to - b.to || a.from - b.from).map((link) => {
      const from = boxes[i][link.from - 1]
      const to = boxes[i + 1][link.to - 1]
      const used = inUsed.get(link.to) ?? 0
      inUsed.set(link.to, used + link.count * scale)
      return {
        from, to, y0: from.y + from.head + out.get(link)!, y1: to.y + to.head + used,
        thick: link.count * scale, litThick: link.lit * scale, stage: link.from,
      }
    })
  })
  const height = Math.max(0, ...boxes.flat().map((box) => box.y + box.head + box.body))
  return { boxes, bands, barWidth: size.barWidth, height }
}

// ─── ① 今日の結論（見本 07c の 1 章、オーナー 1/3 朝の OK）。上から順に見て、最初に当てはまった 1 つ。比べるのは丸める前の値 ───
export const NK225_RULE = { near: 0.25, minority: 50, broad: 60, top5: 50, offset: 40 } as const
/** 見出しに入れる値。pct は公式の終値の前日比（%）。up・down・flat は寄与を出せた銘柄の数（出せない銘柄は入れない）。
 *  pos・neg は上げ・下げの寄与の合計（円、neg は負）。top5 は上位 5 銘柄がその向きの寄与の合計に占める %。 */
export interface Nk225HeadlineInput { ready: boolean; pct: number; change: number; up: number; down: number; flat: number; pos: number; neg: number; top5: number }
export interface Nk225Headline { order: 1 | 2 | 3 | 4 | 5 | 6 | 7; side: 'up' | 'down' | null; text: string }

/** 横ばいの日の金額：小さい側の寄与 ÷ 上げ＋下げの寄与の大きさの和（%）。寄与が無ければ null */
export const minorMoneyShare = (v: Pick<Nk225HeadlineInput, 'pos' | 'neg'>) => {
  const gross = v.pos - v.neg
  return gross > 0 ? (Math.min(v.pos, -v.neg) / gross) * 100 : null
}

export function nk225Headline(v: Nk225HeadlineInput): Nk225Headline {
  if (!v.ready) return { order: 1, side: null, text: '日経平均の値は準備中' }
  if (Math.abs(v.pct) < NK225_RULE.near) { // 横ばいの日は金額で分ける（銘柄の数の偏りは下の小さな字で出す）
    const minor = minorMoneyShare(v)
    return minor != null && minor >= NK225_RULE.offset
      ? { order: 2, side: null, text: '上げと下げが打ち消し合った日' }
      : { order: 3, side: null, text: '指数の動きが小さかった日' }
  }
  const upDay = v.pct > 0
  const counted = v.up + v.down // 変わらずは入れない
  // 指数は動いたのに上げも下げも 0 銘柄（寄与が全部 0）の日は、数が合わないので「準備中」にする（半分ほど、と言えない）
  if (counted === 0) return { order: 1, side: null, text: '日経平均の値は準備中' }
  const sideShare = ((upDay ? v.up : v.down) / counted) * 100
  const w = upDay ? '上' : '下'
  const side = upDay ? 'up' : 'down'
  if (sideShare < NK225_RULE.minority) return { order: 4, side, text: `指数は${w}がったが、${w}げた銘柄は半分より少ない日` }
  if (v.top5 >= NK225_RULE.top5) return { order: 5, side, text: `上位 5 銘柄が${w}げの半分以上を動かした日` }
  if (sideShare >= NK225_RULE.broad) return { order: 6, side, text: `広く${w}がった日` }
  return { order: 7, side, text: `半分ほどの銘柄が${w}がった日` }
}

/** 1 日ぶんのページから見出しの値を作る（日を渡して getNk225Page で読めば、どの日でも同じ形で数えられる）。
 *  寄与が無い・公式の終値の前日比が無い日は ready=false（「準備中」） */
export function nk225HeadlineInput(page: Pick<Nk225Page, 'breakdownReady' | 'index' | 'members'>): Nk225HeadlineInput {
  const movers = page.breakdownReady ? buildMovers(page.members) : null
  const pct = page.index?.changePct
  if (!movers || pct == null || !Number.isFinite(pct) || !Number.isFinite(page.index!.change)) {
    return { ready: false, pct: 0, change: 0, up: 0, down: 0, flat: 0, pos: 0, neg: 0, top5: 0 }
  }
  // 終値から割った率は 0.25% ちょうどでも 0.2499999… になるので、小数 9 桁で丸めてから比べる（画面の字の丸めとは別）
  const rate = Math.round(pct * 1e9) / 1e9
  // 指数は動いたのに上げも下げも 0 銘柄は、数が合わないので準備中（割合の字も出さない）
  if (movers.up + movers.down === 0 && Math.abs(rate) >= NK225_RULE.near) return { ready: false, pct: 0, change: 0, up: 0, down: 0, flat: 0, pos: 0, neg: 0, top5: 0 }
  const sideOf = rate > 0 ? movers.upSide : movers.downSide
  const top = sideOf.top.reduce((total, item) => total + item.points, 0)
  return {
    ready: true, pct: rate, change: page.index!.change, up: movers.up, down: movers.down, flat: movers.flat,
    pos: movers.upSide.sum, neg: movers.downSide.sum, top5: sideOf.sum !== 0 ? (top / sideOf.sum) * 100 : 0,
  }
}

/** 割合の字：整数。境目（40・50・60）の ±0.5 未満だけ小数 1 桁（50.0% と 49.6% を見分ける） */
export const nk225ShareText = (value: number) =>
  `${[NK225_RULE.minority, NK225_RULE.broad, NK225_RULE.offset].some((edge) => Math.abs(value - edge) < 0.5) ? value.toFixed(1) : String(Math.round(value))}%`
