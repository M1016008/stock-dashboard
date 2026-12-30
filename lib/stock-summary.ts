// 個別銘柄の画面の上 2 段（銘柄の概要のカード、③ S1）で使う、計算と表示の形だけの関数。
// 画面（components/stock/StockSummaryCard.tsx）と試験からだけ使う。DB・定期処理は使わない。

export interface SummaryOhlcvRow {
  date: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

/** /api/history?meta=1&calendar=1 の応答。個別銘柄の画面で 1 回だけ読み、カードとチャートで分け合う（③ S2） */
export interface SummaryHistory {
  rows: SummaryOhlcvRow[]
  marketSessions: string[]
  marketAsOfDate: string | null
}

export type SessionReturn =
  | { value: number; reason: null }
  | { value: null; reason: string }

/**
 * 市場の営業日で n 日前の終値からの騰落率（%）。日本株の表の 20日騰落（③ T4、PR #204 の
 * /api/screener。基準の日 = 基準日から数えて 21 番目に新しい日（21 本無ければ NULL、pd.d20_full）、
 * 終値は = で結ぶ）と同じ数え方。日が足りない日は、表もここも値なし（#204 の d5f31ae から同じ）。
 * 基準日か n 日前の日に、この銘柄の正の終値が無ければ値なし（売買停止の日は前の日で埋めない。
 * 基準日の終値が 0 円のときも −100% にしない。#204 の c59954c の表と同じ）。
 */
// 理由は騰落の値の下に 1 行で出す（幅 11 字。長い文は 3 行に折れていた、オーナー 12/30）
const monthDay = (date: string) => date.slice(5).replace('-', '/')

export function sessionReturn(
  rows: readonly SummaryOhlcvRow[],
  sessions: readonly string[],
  anchorDate: string | null,
  n: number,
): SessionReturn {
  if (!anchorDate) return { value: null, reason: '基準の日が不明' }
  const closeOn = (date: string) => rows.find((row) => row.date === date)?.close
  // 表の SQL は値のある日を全部数えるので、基準日に行があれば営業日に入れる（2 回に分けて読んだ間のずれ）
  const withAnchor = closeOn(anchorDate) == null ? sessions : [...sessions, anchorDate]
  const ordered = [...new Set(withAnchor)].filter((date) => date <= anchorDate).sort()
  const baseDate = ordered[ordered.length - 1 - n]
  if (!baseDate) return { value: null, reason: `${n}営業日前の値なし` }
  const current = closeOn(anchorDate)
  if (current == null || !Number.isFinite(current) || current <= 0) {
    return { value: null, reason: `${monthDay(anchorDate)} の終値なし` }
  }
  const base = closeOn(baseDate)
  if (base == null || !Number.isFinite(base) || base <= 0) {
    return { value: null, reason: `${monthDay(baseDate)} の終値なし` }
  }
  return { value: (100 * (current - base)) / base, reason: null }
}

export interface BusinessSegment {
  name: string
  share: number
  /** 四季報の括弧の数（部門の営業利益率） */
  margin: number | null
}

export interface ConsolidatedBusiness {
  /** 【連結事業】か【単独事業】か（見出しに出す。単独を連結と見せない） */
  kind: '連結' | '単独'
  segments: BusinessSegment[]
  /** 【海外】（海外売上の比率）か【輸出】（輸出の比率）の数。2 つは同じ意味とは限らないので、どちらかを overseasLabel に残す */
  overseas: number | null
  overseasLabel: '海外' | '輸出' | null
}

const SEGMENT_PATTERN = /^(.+?)\s*(\d+(?:\.\d+)?)\s*(?:\(\s*([▲△-]?)\s*(\d+(?:\.\d+)?)\s*\))?$/

/** 先頭の【連結事業】【単独事業】「連結事業:」と決算期の〈26・3〉を、順と間の空白によらず外す。単独かどうかも返す */
function splitBusinessHeading(text: string | null | undefined): { kind: ConsolidatedBusiness['kind']; body: string } {
  let body = text?.normalize('NFKC').trim() ?? ''
  let kind: ConsolidatedBusiness['kind'] = '連結'
  let previous = ''
  while (previous !== body) {
    previous = body
    if (/^(?:【単独事業】|単独事業:)/.test(body)) kind = '単独'
    body = body.replace(/^【(?:連結|単独)事業】/, '').replace(/^(?:連結|単独)事業:/, '').replace(/^[<〈《][^>〉》]*[>〉》]/, '').trim()
  }
  return { kind, body }
}

/** 見出しの「連結事業」「単独事業」。読めずに文のまま出すときも、文の先頭で決める（Codex 前の見直し 12/30） */
export function businessKindOf(text: string | null | undefined): ConsolidatedBusiness['kind'] {
  return splitBusinessHeading(text).kind
}

/**
 * 四季報の連結事業（「精密主軸48(12)，減速機31(9)【海外】52」の形）を部門ごとに分ける。
 * 読めない形（数の無い部門・合計が 90〜120 の外）は null を返し、画面は今の文のまま出す。
 */
export function parseConsolidatedBusiness(text: string | null | undefined): ConsolidatedBusiness | null {
  const heading = splitBusinessHeading(text)
  const kind = heading.kind
  let body = heading.body
  if (!body) return null
  let overseas: number | null = null
  let overseasLabel: ConsolidatedBusiness['overseasLabel'] = null
  const overseasAt = body.search(/【(?:海外|輸出)】/)
  if (overseasAt >= 0) {
    // 数の後ろに読めない字が続くときは、切り捨てずに文のまま出す。外してよいのは決算期の〈26・3〉の形だけ
    // （〈北米30〉のような注記は消さない。Codex 12/30 2 周目）
    const match = body.slice(overseasAt).match(/^【(海外|輸出)】\s*(\d+(?:\.\d+)?)\s*(?:[<〈《]\s*\d{2}\s*[・.]\s*\d{1,2}\s*[>〉》])?\s*$/)
    if (!match) return null
    overseasLabel = match[1] as '海外' | '輸出'
    overseas = Number(match[2])
    body = body.slice(0, overseasAt)
  }
  const segments: BusinessSegment[] = []
  for (const item of body.split(/[,、]/).map((part) => part.trim()).filter(Boolean)) {
    const match = item.match(SEGMENT_PATTERN)
    // 「調整▲5」のような負の構成は帯にできないので、文のまま出す
    if (!match || /[▲△\-−]$/.test(match[1].trim())) return null
    const margin = match[4] == null ? null : Number(match[4]) * (match[3] ? -1 : 1)
    segments.push({ name: match[1].trim(), share: Number(match[2]), margin })
  }
  const total = segments.reduce((sum, segment) => sum + segment.share, 0)
  if (segments.length === 0 || total < 90 || total > 120) return null
  return { kind, segments, overseas, overseasLabel }
}

// 数の書き方は決まり 2.4 と、表の部品（#200 の lib/table-format.ts）と同じ形にする（⑤の読み 12/30）。
// マイナスは「−」、0 は符号なし、大きな数は 万・億・兆で有効数字 3〜4 桁。
// #200 と S1 の両方が入ったら、ここの関数は lib/table-format.ts に寄せて 1 つにする（docs/REVIEW_BACKLOG.md）
const MINUS = '−'

function grouped(value: number, digits: number): string {
  return value.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** 0 に丸まった値（0・0.0・0.00）には符号を付けない */
function signed(text: string, negative: boolean, plus = false): string {
  if (/^0(?:\.0+)?$/.test(text)) return text
  return negative ? `${MINUS}${text}` : plus ? `+${text}` : text
}

const LARGE_UNITS = [
  { size: 1e4, label: '万' },
  { size: 1e8, label: '億' },
  { size: 1e12, label: '兆' },
] as const

/** 大きな数（出来高・売買代金・時価総額）: 万・億・兆、有効数字 3〜4 桁（186.2万・52.9億・1.15兆・1,820億）。1 万より小さい数は整数 */
export function formatLargeJp(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  let index = LARGE_UNITS.findLastIndex((unit) => abs >= unit.size)
  if (index < 0) {
    const text = grouped(Math.round(abs), 0)
    return text === '10,000' ? signed('1.00万', value < 0) : signed(text, value < 0)
  }
  for (;;) {
    const size = LARGE_UNITS[index].size
    const scaled = abs / size
    const digitsFor = (n: number) => (n >= 1000 ? 0 : n >= 10 ? 1 : 2)
    // 先に掛けてから単位で割る（10,050 → 1.005 → 100.4999… と小さく丸めない。Codex 12/30）
    const roundAt = (d: number) => Math.round((abs * 10 ** d) / size) / 10 ** d
    let digits = digitsFor(scaled)
    let rounded = roundAt(digits)
    // 丸めて桁が 1 つ増えたら（999.95万 → 1,000.0万）、増えた後の桁数で丸め直す（有効数字 3〜4 桁のまま。Codex 前の見直し 12/30）
    if (digitsFor(rounded) < digits) {
      digits = digitsFor(rounded)
      rounded = roundAt(digits)
    }
    // 9,999.6万 は 1.00億 にする（上の単位が有るとき）
    if (rounded >= 10000 && index < LARGE_UNITS.length - 1) {
      index += 1
      continue
    }
    return signed(grouped(rounded, digits), value < 0) + LARGE_UNITS[index].label
  }
}

/** 騰落率: 小数 2 桁、+1.23%／−0.45%／0.00%（0 に丸まる値は符号なし） */
export function formatSignedPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${signed(Math.abs(value).toFixed(2), value < 0, value > 0)}%`
}

/** 株価: 桁区切り、小数なし（小数がある値だけ 1 桁） */
export function formatPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return signed(grouped(Math.abs(value), Number.isInteger(value) ? 0 : 1), value < 0)
}

/** 前日比の値幅: +12／−5.3／0 */
export function formatSignedPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return signed(grouped(Math.abs(value), Number.isInteger(value) ? 0 : 1), value < 0, value > 0)
}

/** 出した字の符号で色を決める（+ は上昇、− は下落、符号の無い 0 は変化なし）。字と色が食い違わない（Codex 12/30） */
export function signedTextTone(text: string): string {
  return text.startsWith('+') ? 'up' : text.startsWith(MINUS) ? 'down' : 'neutral'
}

/** 上昇＝赤・下落＝青（globals.css の .up・.down、決まり 12/26）。小数 2 桁で 0 になる値は変化なし（formatSignedPercent と同じ丸め） */
export function toneClass(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || Math.abs(value).toFixed(2) === '0.00') return 'neutral'
  return value > 0 ? 'up' : 'down'
}
