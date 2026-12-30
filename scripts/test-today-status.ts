import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TodayStatusBand } from '@/components/today/TodayStatusBand'
import { expectedLatestTradingDate } from '@/lib/server/data-freshness'
import { expectedLatestUsTradingDate } from '@/lib/server/us-data-freshness'
import {
  expectedTodayTradingDate, formatTodayDate, todayStatusItem, todayStatusSummary, usDailyNotice,
  type TodayStatusInput, type TodayStatusMarket, type UsDailyUpdateStatus,
} from '@/lib/today-status'

// 時刻はすべて JST で書き、UTC に直す（日本は夏時間なし）
const at = (jst: string) => new Date(Date.parse(`${jst}:00+09:00`))
const sec = (jst: string) => at(jst).getTime() / 1000
const item = (market: TodayStatusMarket, now: string, input: Partial<TodayStatusInput>) =>
  todayStatusItem(market, { key: 'price', valueDate: null, finishedAt: null, ...input }, at(now))
const pick = (market: TodayStatusMarket, now: string, input: Partial<TodayStatusInput>) => {
  const { kind, text } = item(market, now, input)
  return [kind, text]
}

// 期待する取引日は今の関数をそのまま使う。日付の字
for (const now of ['2026-12-29T15:00', '2026-12-29T17:00', '2026-11-24T06:00', '2026-11-24T08:00']) {
  assert.equal(expectedTodayTradingDate('JP', at(now)), expectedLatestTradingDate(at(now)), now)
  assert.equal(expectedTodayTradingDate('US', at(now)), expectedLatestUsTradingDate(at(now)), now)
}
assert.equal(formatTodayDate('2026-12-29'), '12/29（火）')
assert.equal(formatTodayDate('2027-01-04'), '1/4（月）')

// 日本株の平常: 株価は時刻なしで日付だけ（O2）、6 ステージは済んだ時刻
assert.deepEqual(pick('JP', '2026-12-29T18:30', { valueDate: '2026-12-29' }), ['ok', '12/29 の値・済み'])
assert.deepEqual(pick('JP', '2026-12-29T18:30', { key: 'stage', valueDate: '2026-12-29', finishedAt: sec('2026-12-29T17:52') }), ['ok', '17:52 済み'])
assert.equal(item('JP', '2026-12-29T18:30', { valueDate: '2026-12-29' }).asOf, '2026-12-29')
// 済んだ日が値の日と違えば日付も。ミリ秒でも同じ
assert.deepEqual(pick('US', '2026-11-24T13:10', { key: 'stage', valueDate: '2026-11-23', finishedAt: sec('2026-11-24T12:48') * 1000 }), ['ok', '11/24 12:48 済み'])
// 壊れた時刻（2000〜2100 年の外・Date の範囲の外・NaN）は投げずに日付だけ
for (const finishedAt of [1e17, -1e17, 8.64e15, 8.64e15 - 9 * 3600_000, 1e14, 1, Number.NaN, Number.POSITIVE_INFINITY]) {
  assert.deepEqual(pick('JP', '2026-12-29T18:30', { valueDate: '2026-12-29', finishedAt }), ['ok', '12/29 の値・済み'], String(finishedAt))
}

// 日本株の更新待ち（16:30〜18:00 に前の営業日の値）は灰色で数えない。18:00 ちょうどから遅れ
assert.deepEqual(pick('JP', '2026-12-29T17:00', { valueDate: '2026-12-28' }), ['waiting', '更新待ち・12/28 の値'])
assert.deepEqual(pick('JP', '2026-12-29T17:59', { key: 'stage', valueDate: '2026-12-28' }), ['waiting', '更新待ち・12/28 の値'])
assert.deepEqual(pick('JP', '2026-12-29T18:00', { valueDate: '2026-12-28' }), ['late', '12/29 分はまだ・12/28 の値'])
// 期待する取引日の 16:29 は前の日が期待する日（済み）、16:30 から更新待ち
assert.deepEqual(pick('JP', '2026-12-29T16:29', { valueDate: '2026-12-28' }), ['ok', '12/28 の値・済み'])
assert.equal(item('JP', '2026-12-29T16:30', { valueDate: '2026-12-28' }).kind, 'waiting')
// 箱ごとの時刻: ML の速い回は 19:30 まで、21:10 の回で入る条件の当てはめ・日経平均の内訳・決算の予定は 23:30 まで更新待ち
assert.equal(item('JP', '2026-12-29T19:29', { key: 'ml', valueDate: '2026-12-28' }).kind, 'waiting')
assert.equal(item('JP', '2026-12-29T19:30', { key: 'ml', valueDate: '2026-12-28' }).kind, 'late')
assert.equal(item('JP', '2026-12-29T22:00', { key: 'earnings', valueDate: '2026-12-28' }).label, '決算の予定')
for (const key of ['conditions', 'nikkei', 'earnings'] as const) {
  assert.equal(item('JP', '2026-12-29T22:00', { key, valueDate: '2026-12-28' }).kind, 'waiting', key)
  assert.equal(item('JP', '2026-12-29T23:30', { key, valueDate: '2026-12-28' }).kind, 'late', key)
}
// 祝日の翌日（11/23 月は勤労感謝の日、11/24 火）の朝は 11/20 の値で済み、夕方は更新待ち
assert.equal(expectedLatestTradingDate(at('2026-11-24T10:00')), '2026-11-20')
assert.equal(item('JP', '2026-11-24T10:00', { valueDate: '2026-11-20' }).kind, 'ok')
assert.equal(item('JP', '2026-11-24T17:00', { valueDate: '2026-11-20' }).kind, 'waiting')
// 前の日の更新も済んでいない（2 営業日前の値）のは、時間の中でも遅れ。翌朝に残っていても遅れ
assert.equal(item('JP', '2026-12-29T17:00', { valueDate: '2026-12-25' }).kind, 'late')
assert.deepEqual(pick('JP', '2026-12-30T09:00', { valueDate: '2026-12-28' }), ['late', '12/29 分はまだ・12/28 の値'])
// 土曜は金曜の値で平常、木曜の値なら遅れ
assert.equal(item('JP', '2026-12-26T10:00', { valueDate: '2026-12-25' }).kind, 'ok')
assert.equal(item('JP', '2026-12-26T10:00', { valueDate: '2026-12-24' }).kind, 'late')
// 年末年始: 元日は大納会 12/30 の値で平常、大発会 1/4 の夕方は 12/30 の値で更新待ち
assert.equal(item('JP', '2027-01-01T10:00', { valueDate: '2026-12-30' }).kind, 'ok')
assert.deepEqual(pick('JP', '2027-01-04T17:00', { valueDate: '2026-12-30' }), ['waiting', '更新待ち・12/30 の値'])
// 日本の祝日（2026-11-23）は前の営業日 11/20 の値で平常。同じ日に米国は営業
assert.equal(item('JP', '2026-11-23T17:00', { valueDate: '2026-11-20' }).kind, 'ok')

// 無し: 理由を「— 理由」で出し、数えない。日付が読めない値も無しにする
assert.deepEqual(pick('US', '2026-11-24T08:00', { key: 'ml', noneReason: '米国株は無し' }), ['none', '— 米国株は無し'])
assert.deepEqual(pick('JP', '2026-12-29T18:30', { key: 'conditions' }), ['none', '— まだ無い'])
assert.deepEqual(pick('JP', '2026-12-29T18:30', { valueDate: '12/29' }), ['none', '— 値の日付が読めない'])
assert.equal(item('JP', '2026-12-29T18:30', { valueDate: null }).asOf, null)

// 米国株: 遅れの時刻は持たない。us.dailyUpdate が無い（今の main）と、どれだけ古くても知らせを出さない
assert.equal(item('US', '2026-11-24T06:00', { valueDate: '2026-11-20' }).kind, 'ok') // 06:30 前は 11/20 が最新
assert.deepEqual(pick('US', '2026-11-24T08:00', { valueDate: '2026-11-23' }), ['ok', '11/23 の値・済み']) // 日本の祝日、米国は営業
assert.deepEqual(pick('US', '2026-11-24T08:00', { valueDate: '2026-11-20' }), ['waiting', '更新待ち・11/20 の値'])
assert.equal(item('US', '2026-11-24T15:00', { key: 'stage', valueDate: '2026-11-18' }).kind, 'waiting')
assert.equal(item('US', '2027-01-01T08:00', { valueDate: '2026-12-30' }).kind, 'waiting') // 米国の大みそかの分を待つ

const update = (state: string, notice: string | null, expected = '2026-11-23'): UsDailyUpdateStatus => ({ expected, state, notice })
const arrived = update('not_arrived', '届いていない')
const finished = update('not_finished', '終わっていない')
// not_arrived は株価に、not_finished は 6 ステージに notice の文を出す
assert.deepEqual(pick('US', '2026-11-24T12:00', { valueDate: '2026-11-20', usDailyUpdate: arrived }), ['late', '11/23 分が届いていない・11/20 の値'])
assert.equal(item('US', '2026-11-24T12:00', { key: 'stage', valueDate: '2026-11-20', usDailyUpdate: arrived }).kind, 'waiting')
assert.deepEqual(pick('US', '2026-11-24T14:00', { key: 'stage', valueDate: '2026-11-20', usDailyUpdate: finished }), ['late', '11/23 分が終わっていない・11/20 の値'])
assert.equal(item('US', '2026-11-24T14:00', { valueDate: '2026-11-23', usDailyUpdate: finished }).kind, 'ok')
// complete・pending は出さない。値がもう期待する日なら、知らせがあっても済み
for (const state of ['complete', 'pending']) {
  assert.equal(item('US', '2026-11-24T14:00', { valueDate: '2026-11-20', usDailyUpdate: update(state, null) }).kind, 'waiting', state)
}
assert.equal(item('US', '2026-11-24T14:00', { valueDate: '2026-11-23', usDailyUpdate: arrived }).kind, 'ok')
// 形の検め: state が 4 つ以外・notice が state と合わない・expected が日付でない・欄が無いは出さない
for (const bad of [update('broken', '届いていない'), update('toString', '届いていない'), update('not_arrived', '終わっていない'), update('not_arrived', '届いていない', '11/23'), {}, null, undefined]) {
  assert.equal(usDailyNotice(bad), null, JSON.stringify(bad))
}
assert.deepEqual(usDailyNotice(finished), { key: 'stage', day: '2026-11-23', text: '終わっていない' })
// ② の期待する日がこの画面の期待する日より後でも、遅れを隠さない（知らせを先に見る）
assert.deepEqual(pick('US', '2026-11-24T08:00', { valueDate: '2026-11-23', usDailyUpdate: update('not_arrived', '届いていない', '2026-11-24') }), ['late', '11/24 分が届いていない・11/23 の値'])
// ない日は読まない（形だけ合う 2026-99-99、うるう年でない 2/29）。うるう年の 2/29 は読む
for (const expected of ['2026-99-99', '2026-02-29', '2026-13-01']) assert.equal(usDailyNotice(update('not_arrived', '届いていない', expected)), null, expected)
assert.deepEqual(pick('JP', '2026-12-29T18:30', { valueDate: '2026-99-99' }), ['none', '— 値の日付が読めない'])
assert.equal(usDailyNotice(update('not_arrived', '届いていない', '2028-02-29'))?.day, '2028-02-29')
// 日本株の側は us.dailyUpdate を読まない
assert.equal(item('JP', '2026-12-29T17:00', { valueDate: '2026-12-28', usDailyUpdate: arrived }).kind, 'waiting')

// 帯のまとめ: 数えるのは遅れだけ
const jpNow = (key: TodayStatusInput['key'], valueDate: string | null, noneReason?: string) =>
  item('JP', '2026-12-29T18:30', { key, valueDate, noneReason })
const okBand = [jpNow('price', '2026-12-29'), jpNow('stage', '2026-12-29'), jpNow('ml', null, '表がまだ無い')]
assert.deepEqual(todayStatusSummary(okBand), { unusual: 0, text: 'すべて済み' })
assert.deepEqual(todayStatusSummary([item('JP', '2026-12-29T17:00', { valueDate: '2026-12-28' }), okBand[2]]), { unusual: 0, text: '平常・更新待ちあり' })
const lateBand = [jpNow('price', '2026-12-28'), jpNow('stage', '2026-12-28'), item('JP', '2026-12-29T17:00', { key: 'conditions', valueDate: '2026-12-28' }), okBand[2]]
assert.deepEqual(todayStatusSummary(lateBand), { unusual: 2, text: '2 件が平常と違う' })
// 済んだ値が 1 つも無い日（米国株の DB が読めない、など）に「すべて済み」と出さない。株価が読めないのは平常と違う（Codex 12/30）
const usDown = [item('US', '2026-11-24T08:00', { noneReason: '分析用の DB が読めない' }), item('US', '2026-11-24T08:00', { key: 'ml', noneReason: '' })]
assert.equal(usDown[1].text, '— まだ無い')
assert.deepEqual(todayStatusSummary(usDown), { unusual: 1, text: '1 件が平常と違う' })
// 準備中の箱（ML など）の「— 理由」だけなら数えない
assert.deepEqual(todayStatusSummary([usDown[1]]), { unusual: 0, text: '— 済んだ値が無い' })
// 株価だけ済みで 6 ステージが無いときに「すべて済み」と出さない（Codex 12/30）
const stageMissing = [jpNow('price', '2026-12-29'), jpNow('stage', null, '6 ステージがまだ無い'), okBand[2]]
assert.deepEqual(todayStatusSummary(stageMissing), { unusual: 1, text: '1 件が平常と違う' })
assert.match(renderToStaticMarkup(createElement(TodayStatusBand, { items: stageMissing })), /6ステージ <span data-status-kind="none" class="inline-block whitespace-nowrap rounded bg-amber-100/, '黄の印')
assert.match(renderToStaticMarkup(createElement(TodayStatusBand, { items: stageMissing })), /ML の確率 <span data-status-kind="none" class="ml-0\.5 /, '準備中の箱は灰色のまま')

// 書いている途中の日（値の日は期待する日だが、行の数が前の日の 98% に届かない。Codex 12/30）
const counts = (latest: number | null, previous: number | null) => ({ latest, previous })
assert.deepEqual(pick('JP', '2026-12-29T17:10', { valueDate: '2026-12-29', counts: counts(1200, 4000) }), ['waiting', '更新の途中・1,200/4,000 件'])
assert.deepEqual(pick('JP', '2026-12-29T18:30', { valueDate: '2026-12-29', counts: counts(1200, 4000) }), ['late', '12/29 分が途中・1,200/4,000 件'], '箱の時刻を過ぎたら遅れ')
assert.deepEqual(pick('JP', '2026-12-30T09:00', { valueDate: '2026-12-29', counts: counts(1200, 4000) }), ['late', '12/29 分が途中・1,200/4,000 件'], '次の日の朝も途中なら遅れ')
assert.equal(item('JP', '2026-12-29T18:30', { valueDate: '2026-12-29', counts: counts(3921, 4000) }).kind, 'ok', '98% ちょうど（3,920）より多ければ済み')
assert.equal(item('JP', '2026-12-29T18:30', { valueDate: '2026-12-29', counts: counts(3919, 4000) }).kind, 'late')
assert.equal(item('JP', '2026-12-29T18:30', { valueDate: '2026-12-29', counts: counts(4100, 4000) }).kind, 'ok', '前の日より多いのは済み')
for (const unknown of [counts(null, 4000), counts(10, null), counts(10, 0), counts(Number.NaN, 4000), null]) {
  assert.equal(item('JP', '2026-12-29T18:30', { valueDate: '2026-12-29', counts: unknown }).kind, 'ok', `数が分からなければ今までどおり ${JSON.stringify(unknown)}`)
}
assert.deepEqual(pick('US', '2026-11-24T08:00', { valueDate: '2026-11-23', counts: counts(10, 5000) }), ['waiting', '更新の途中・10/5,000 件'], '米国株は遅れを ② の知らせで決めるので途中は更新待ち')

// 描画: 見出し・区切り・遅れだけ黄の印・灰色の字・右端のまとめ
const html = renderToStaticMarkup(createElement(TodayStatusBand, { items: lateBand }))
assert.match(html, /^<div role="status" aria-label="更新の状況" class="card /)
assert.match(html, /<b>更新<\/b><span class="whitespace-nowrap[^"]*">株価 <span data-status-kind="late"/)
assert.equal(html.match(/aria-hidden="true"[^>]*>｜<\/span>/g)?.length, 3)
assert.equal(html.match(/bg-amber-100/g)?.length, 2)
assert.match(html, /data-status-kind="waiting" class="[^"]*text-\[var\(--color-text-tertiary\)\]">更新待ち・12\/28 の値</)
assert.match(html, /data-status-kind="none"[^>]*>— 表がまだ無い</)
assert.match(html, />2 件が平常と違う<\/span><\/div>$/)
assert.match(renderToStaticMarkup(createElement(TodayStatusBand, { items: okBand })), />すべて済み<\/span><\/div>$/)

// 文で確かめる: サーバーで描く・DB を直に読まない・米国株の時刻を持たない・書く形が無い
const lib = readFileSync('lib/today-status.ts', 'utf8')
const band = readFileSync('components/today/TodayStatusBand.tsx', 'utf8')
assert.doesNotMatch(band, /^['"]use client['"]/m)
for (const source of [lib, band]) {
  assert.doesNotMatch(source, /from '@\/lib\/db\/|us-daily-update-status/)
  assert.doesNotMatch(source, /\b(?:INSERT|DELETE|PRAGMA|VACUUM)\b|\bUPDATE\s+\w+\s+SET\b|\.run\(|\.batch\(|child_process|['"]use server['"]/)
}
assert.doesNotMatch(lib, /11:30|13:30|(?:11|13) \* 60/)

console.log('today status tests passed')
