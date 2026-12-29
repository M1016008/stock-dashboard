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
export function sessionReturn(
  rows: readonly SummaryOhlcvRow[],
  sessions: readonly string[],
  anchorDate: string | null,
  n: number,
): SessionReturn {
  if (!anchorDate) return { value: null, reason: '基準の営業日が分かりません' }
  const closeOn = (date: string) => rows.find((row) => row.date === date)?.close
  // 表の SQL は値のある日を全部数えるので、基準日に行があれば営業日に入れる（2 回に分けて読んだ間のずれ）
  const withAnchor = closeOn(anchorDate) == null ? sessions : [...sessions, anchorDate]
  const ordered = [...new Set(withAnchor)].filter((date) => date <= anchorDate).sort()
  const baseDate = ordered[ordered.length - 1 - n]
  if (!baseDate) return { value: null, reason: `${n}営業日前までの値がありません` }
  const current = closeOn(anchorDate)
  if (current == null || !Number.isFinite(current) || current <= 0) {
    return { value: null, reason: `${anchorDate} の終値がありません` }
  }
  const base = closeOn(baseDate)
  if (base == null || !Number.isFinite(base) || base <= 0) {
    return { value: null, reason: `${n}営業日前（${baseDate}）の終値がありません` }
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

/** 円の大きな数を見本の形（1,820億・1.25兆・3,400万）に。丸めて上の単位に届いたら上の単位で出す */
export function formatYenCompact(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  const format = (amount: number, digits: number) => {
    const text = amount.toLocaleString('ja-JP', { maximumFractionDigits: digits })
    return text === '0' ? '0' : `${sign}${text}`
  }
  if (abs >= 1e12 || Math.round(abs / 1e8) >= 1e4) return `${format(abs / 1e12, 2)}兆`
  if (abs >= 1e10 || Number((abs / 1e8).toFixed(1)) >= 100) return `${format(Math.round(abs / 1e8), 0)}億`
  if (abs >= 1e8 || Math.round(abs / 1e4) >= 1e4) return `${format(abs / 1e8, 1)}億`
  if (abs >= 1e4 || Math.round(abs) >= 1e4) return `${format(Math.round(abs / 1e4), 0)}万`
  return format(Math.round(abs), 0)
}

/** 表（日本株 従来テクニカル）と同じ、符号つきで小数 2 桁 */
export function formatSignedPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
}

export function formatPrice(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return (value || 0).toLocaleString('ja-JP', { maximumFractionDigits: 1 })
}

/** 上昇＝赤・下落＝青（globals.css の .up・.down、決まり 12/26） */
export function toneClass(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value === 0) return 'neutral'
  return value > 0 ? 'up' : 'down'
}
