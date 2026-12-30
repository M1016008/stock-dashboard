// 「今日」の更新の帯: 箱ごとに「いつの値・済んだか・遅れか・無しか」を決める（DB は読まない）
import { expectedLatestTradingDate } from '@/lib/server/data-freshness'
import { getPreviousJpTradingDate } from '@/lib/server/jp-market-calendar'
import { expectedLatestUsTradingDate } from '@/lib/server/us-data-freshness'

export type TodayStatusMarket = 'JP' | 'US'
// earnings（決算の予定）は「今日」では出さず、ウォッチリストの帯が使う（⑤ WL2、12/30）
export type TodayStatusKey = 'price' | 'stage' | 'conditions' | 'ml' | 'nikkei' | 'earnings'
export type TodayStatusKind = 'ok' | 'waiting' | 'late' | 'none'
export type TodayStatusItem = { key: TodayStatusKey; label: string; kind: TodayStatusKind; text: string; asOf: string | null }
// 米国株の毎日の更新の状態（② の PR の `us.dailyUpdate`、まだ main に無い）のうち、読む欄だけ
export type UsDailyUpdateStatus = { expected?: string | null; state?: string | null; notice?: string | null }
export type TodayStatusInput = {
  key: TodayStatusKey
  valueDate: string | null
  finishedAt: number | null // 済んだ時刻（unix 秒かミリ秒。daily_snapshots.computed_at は秒）
  noneReason?: string
  usDailyUpdate?: UsDailyUpdateStatus | null // 米国株だけ。無ければ米国株の遅れの知らせは出さない
  // 値の日と前の日の行の数。渡せば、値の日の数が前の日より大きく少ないとき「済み」と言わない（書いている途中の日）
  counts?: { latest: number | null; previous: number | null } | null
}

export const TODAY_STATUS_LABELS: Record<TodayStatusKey, string> = {
  price: '株価', stage: '6ステージ', conditions: '条件の当てはめ', ml: 'ML の確率', nikkei: '日経平均の内訳', earnings: '決算の予定',
}
// 日本株はこの時刻（JST）を過ぎても期待する取引日の値が無ければ遅れ（Claude Code の判断）。夕方の回（16:40〜18:10）は
// 株価・6 ステージと ML の速い回（上限 75 分）まで。指数・保存した条件の評価・決算の予定（batch-earnings）は 21:10 の回だけ
// （scripts/install-local-auto-update.ts の UPDATE_LATEST_OPTIONAL_AFTER_HOUR=21、scripts/update-latest.ts の optionalScripts）
export const JP_LATE_AFTER_MINUTES: Record<TodayStatusKey, number> = {
  price: 18 * 60, stage: 18 * 60, ml: 19 * 60 + 30, conditions: 23 * 60 + 30, nikkei: 23 * 60 + 30, earnings: 23 * 60 + 30,
}
const YMD = /^\d{4}-\d{2}-\d{2}$/
// 形だけでなく、ある日か（2026-99-99・2026-02-29 は読めない）
const isRealDate = (date: string) => {
  if (!YMD.test(date)) return false
  const time = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date)
}
const WEEKDAYS = '日月火水木金土'
// 値の日の行が前の日の 98% に届かなければ書いている途中とみなす（Claude Code の判断：上場・廃止で日ごとに変わるのは数件）
export const TODAY_PARTIAL_RATIO = 0.98

export function expectedTodayTradingDate(market: TodayStatusMarket, now: Date): string {
  return market === 'US' ? expectedLatestUsTradingDate(now) : expectedLatestTradingDate(now)
}

// 「12/29」と「12/29（火）」
export function shortDate(date: string): string {
  const [, m, d] = date.split('-').map(Number)
  return `${m}/${d}`
}
export function formatTodayDate(date: string): string {
  return `${shortDate(date)}（${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`
}

// 日本は夏時間が無いので、UTC に 9 時間を足して日付と分を読む
function jst(time: number): { date: string; minute: number; hhmm: string } {
  const iso = new Date(time + 9 * 3600_000).toISOString()
  return { date: iso.slice(0, 10), minute: Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)), hhmm: iso.slice(11, 16) }
}

// O2（オーナーの答え待ち）: 済んだ時刻が無い値（株価）は日付だけ「12/29 の値・済み」。
// 時刻を出すことになったら、呼ぶ側が finishedAt を渡すだけでよい（日が値の日と違えば「12/30 12:48 済み」）
const SANE_TIME_MIN = Date.UTC(2000, 0, 1)
const SANE_TIME_MAX = Date.UTC(2100, 0, 1)
function doneText(valueDate: string, finishedAt: number | null): string {
  const ms = finishedAt == null ? NaN : finishedAt < 1e11 ? finishedAt * 1000 : finishedAt
  // 時刻が無い・壊れている（2000〜2100 年の外）ときは日付だけ（Date の範囲の外で toISOString が投げて画面が落ちる・年が 6 桁になって字が崩れるのを防ぐ）
  if (!Number.isFinite(ms) || ms < SANE_TIME_MIN || ms > SANE_TIME_MAX) return `${shortDate(valueDate)} の値・済み`
  const done = jst(ms)
  return done.date === valueDate ? `${done.hhmm} 済み` : `${shortDate(done.date)} ${done.hhmm} 済み`
}

// O1（オーナーの答え待ち）: 更新の途中（前の日の値のまま）の出し方。
// おすすめ = 灰色の字「更新待ち・12/29 の値」で、「平常と違う」に数えない。黄の印にするなら kind を 'late' にするだけ
// （数え方は todayStatusSummary が kind で決めるので、ほかは直さなくてよい）
function waitingStatus(valueDate: string): { kind: TodayStatusKind; text: string } {
  return { kind: 'waiting', text: `更新待ち・${shortDate(valueDate)} の値` }
}

// 米国株の遅れ（「届いていない」「終わっていない」）の時刻と状態は ② の us.dailyUpdate が決める。P5 は読むだけ。
// 欄が無い・state が 4 つ（complete・pending・not_arrived・not_finished）のどれでもない・notice が合わないときは出さない
const US_NOTICES: Record<string, readonly [TodayStatusKey, string]> = {
  not_arrived: ['price', '届いていない'],
  not_finished: ['stage', '終わっていない'],
}
export function usDailyNotice(update: UsDailyUpdateStatus | null | undefined): { key: TodayStatusKey; day: string; text: string } | null {
  if (!update || typeof update.state !== 'string' || typeof update.expected !== 'string' || !isRealDate(update.expected)) return null
  const entry = Object.hasOwn(US_NOTICES, update.state) ? US_NOTICES[update.state] : null
  return entry && update.notice === entry[1] ? { key: entry[0], day: update.expected, text: entry[1] } : null
}

// 書いている途中か（数が無い・前の日が 0 のときは決めない）
function partialCounts(counts: TodayStatusInput['counts']): { latest: number; previous: number } | null {
  const latest = counts?.latest
  const previous = counts?.previous
  if (latest == null || previous == null || !Number.isFinite(latest) || !Number.isFinite(previous) || previous <= 0) return null
  return latest < previous * TODAY_PARTIAL_RATIO ? { latest, previous } : null
}
const countText = (counts: { latest: number; previous: number }) =>
  `${counts.latest.toLocaleString('ja-JP')}/${counts.previous.toLocaleString('ja-JP')} 件`

export function todayStatusItem(market: TodayStatusMarket, input: TodayStatusInput, now: Date): TodayStatusItem {
  const head = { key: input.key, label: TODAY_STATUS_LABELS[input.key] }
  const value = input.valueDate
  if (!value) return { ...head, kind: 'none', text: `— ${input.noneReason || 'まだ無い'}`, asOf: null }
  if (!isRealDate(value)) return { ...head, kind: 'none', text: '— 値の日付が読めない', asOf: null }
  // 米国株は ② の us.dailyUpdate の知らせを先に見る（その期待する日が、この画面の期待する日より後でも遅れを隠さない）
  const notice = market === 'US' ? usDailyNotice(input.usDailyUpdate) : null
  if (notice && notice.key === input.key && value < notice.day) {
    return { ...head, kind: 'late', text: `${shortDate(notice.day)} 分が${notice.text}・${shortDate(value)} の値`, asOf: value }
  }
  const expected = expectedTodayTradingDate(market, now)
  const at = jst(now.getTime())
  if (value >= expected) {
    // 期待する日の値でも、行の数が前の日より大きく少なければ書いている途中（Codex 12/30）。日本株は箱ごとの時刻を過ぎたら遅れ
    const partial = partialCounts(input.counts)
    if (!partial) return { ...head, kind: 'ok', text: doneText(value, input.finishedAt), asOf: value }
    if (market === 'JP' && !(at.date === value && at.minute < JP_LATE_AFTER_MINUTES[input.key])) {
      return { ...head, kind: 'late', text: `${shortDate(value)} 分が途中・${countText(partial)}`, asOf: value }
    }
    return { ...head, kind: 'waiting', text: `更新の途中・${countText(partial)}`, asOf: value }
  }
  if (market === 'US') return { ...head, ...waitingStatus(value), asOf: value }
  // 日本株: 期待する取引日の 16:30〜箱ごとの時刻に前の営業日の値なら更新待ち。ほかは遅れ（前の日の更新も済んでいない、など）
  if (at.date === expected && at.minute < JP_LATE_AFTER_MINUTES[input.key] && value === getPreviousJpTradingDate(expected)) {
    return { ...head, ...waitingStatus(value), asOf: value }
  }
  return { ...head, kind: 'late', text: `${shortDate(expected)} 分はまだ・${shortDate(value)} の値`, asOf: value }
}

// 「平常と違う」に数えるのは late と、株価・6 ステージが無い・読めない時（Codex 12/30：株価だけ済みで 6 ステージが無いのに
// 「すべて済み」と出た）。更新待ちと、準備中の箱（条件・ML・日経）の「— 理由」は数えない（見本 01-today.html の statusRow）
const CORE_KEYS: ReadonlySet<TodayStatusKey> = new Set(['price', 'stage'])
export const isUnusualTodayStatus = (item: TodayStatusItem) => item.kind === 'late' || (item.kind === 'none' && CORE_KEYS.has(item.key))
export function todayStatusSummary(items: readonly TodayStatusItem[]): { unusual: number; text: string } {
  const unusual = items.filter(isUnusualTodayStatus).length
  if (unusual > 0) return { unusual, text: `${unusual} 件が平常と違う` }
  if (items.some((item) => item.kind === 'waiting')) return { unusual, text: '平常・更新待ちあり' }
  return { unusual, text: items.some((item) => item.kind === 'ok') ? 'すべて済み' : '— 済んだ値が無い' }
}
