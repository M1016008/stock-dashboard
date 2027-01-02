// 上の帯の「東証／NYSE 開場」の試験（lib/market-session.ts）。休日・平日・短縮取引の日。
// 日付は東証と NYSE の公表しているカレンダーの形（祝日・年末年始・米国の祝日・13:00 ET の短縮）に合わせた。
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { commoditySession, isUsEarlyCloseDate, nyseSession, tseSession } from '@/lib/market-session'

const at = (iso: string) => new Date(iso)
const tse = (iso: string) => tseSession(at(iso))
const nyse = (iso: string) => nyseSession(at(iso))

// 東証：1/1（金・元日）と 12/31 は休場、土日も休場、成人の日（2027-01-11）も休場
assert.deepEqual(tse('2027-01-01T01:00:00Z'), { state: 'holiday', label: '休場', note: '休場日（年末年始の休み）' })
assert.equal(tse('2026-12-31T01:00:00Z').state, 'holiday')
assert.equal(tse('2027-01-09T01:00:00Z').note, '休場日（土日）')
assert.equal(tse('2027-01-11T01:00:00Z').note, '休場日（祝日）')
// 平日（1/4 の大発会・12/30 の大納会）は 9:00〜15:30
assert.equal(tse('2027-01-04T01:00:00Z').label, '開場')
assert.equal(tse('2026-12-30T01:00:00Z').label, '開場')
assert.equal(tse('2027-01-03T23:59:00Z').label, '閉場', '1/4 の 8:59')
assert.equal(tse('2027-01-04T00:00:00Z').label, '開場', '9:00')
assert.equal(tse('2027-01-04T06:29:00Z').label, '開場', '15:29')
assert.equal(tse('2027-01-04T06:30:00Z').label, '閉場', '15:30')
// 昼休み 11:30〜12:30（前場の終わり 11:29 までは開場、後場は 12:30 から）
assert.equal(tse('2027-01-04T02:29:00Z').label, '開場', '11:29')
assert.deepEqual(tse('2027-01-04T02:30:00Z'), { state: 'break', label: '昼休み', note: '昼休み（11:30〜12:30）' }, '11:30')
assert.equal(tse('2027-01-04T03:29:00Z').label, '昼休み', '12:29')
assert.equal(tse('2027-01-04T03:30:00Z').label, '開場', '12:30')
assert.equal(tse('2027-01-11T02:30:00Z').label, '休場', '祝日の 11:30 は休場のまま')

// 米国の短縮取引の日：7/3・感謝祭の翌日・12/24。休場や土日に当たる年は短縮にしない
assert.equal(isUsEarlyCloseDate('2025-07-03'), true, '木')
assert.equal(isUsEarlyCloseDate('2026-07-03'), false, '7/4 が土で 7/3 は休場')
assert.equal(isUsEarlyCloseDate('2027-07-03'), false, '土')
assert.equal(isUsEarlyCloseDate('2026-11-27'), true, '感謝祭 11/26 の翌日')
assert.equal(isUsEarlyCloseDate('2027-11-26'), true, '感謝祭 11/25 の翌日')
assert.equal(isUsEarlyCloseDate('2026-12-24'), true, '木')
assert.equal(isUsEarlyCloseDate('2027-12-24'), false, '12/25 が土で 12/24 は休場')
assert.equal(isUsEarlyCloseDate('2028-12-24'), false, '日')
assert.equal(isUsEarlyCloseDate('2026-12-23'), false)

// NYSE：短縮の日は 9:30〜13:00、その後は閉場（説明に短縮の日と出す）
assert.deepEqual(nyse('2026-11-27T17:59:00Z'), { state: 'open', label: '開場 短縮', note: '短縮取引（13:00 ET まで）' })
assert.deepEqual(nyse('2026-11-27T18:00:00Z'), { state: 'closed', label: '閉場', note: '短縮取引の日（13:00 ET まで）' })
assert.equal(nyse('2026-12-24T15:00:00Z').label, '開場 短縮')
assert.equal(nyse('2025-07-03T16:59:00Z').label, '開場 短縮', '夏時間 12:59 ET')
// 休場：感謝祭・クリスマス・振替の 7/3・土日
assert.deepEqual(nyse('2026-11-26T16:00:00Z'), { state: 'holiday', label: '休場', note: '休場日（米国の祝日）' })
assert.equal(nyse('2026-12-25T16:00:00Z').state, 'holiday')
assert.equal(nyse('2026-07-03T15:00:00Z').state, 'holiday')
assert.equal(nyse('2027-01-02T16:00:00Z').note, '休場日（土日）')
// 平日：9:30〜16:00
assert.equal(nyse('2027-01-05T14:29:00Z').label, '閉場', '9:29 ET')
assert.equal(nyse('2027-01-05T14:30:00Z').label, '開場', '9:30 ET')
assert.equal(nyse('2027-01-05T20:59:00Z').label, '開場', '15:59 ET')
assert.deepEqual(nyse('2027-01-05T21:00:00Z'), { state: 'closed', label: '閉場', note: null })
// 米国の 1/1 は休場、同じ時刻の東証も休場
assert.equal(nyse('2027-01-01T15:00:00Z').state, 'holiday')

// 商品 ETF：どちらかが開いていれば開場（東証が休場でも NYSE が開いていれば開場）
assert.equal(commoditySession(at('2027-01-11T15:00:00Z')).label, '開場', '成人の日の夜・NYSE は平日')
assert.equal(commoditySession(at('2027-01-01T15:00:00Z')).label, '閉場')
// 東証が昼休みで NYSE も閉まっているとき（JST 11:30〜12:30 は ET の夜）は昼休み
assert.equal(commoditySession(at('2027-01-04T02:29:00Z')).label, '開場', '11:29')
assert.deepEqual(commoditySession(at('2027-01-04T02:30:00Z')), { state: 'break', label: '昼休み', note: '昼休み（11:30〜12:30）' }, '11:30')
assert.equal(commoditySession(at('2027-01-04T03:29:00Z')).label, '昼休み', '12:29')
assert.equal(commoditySession(at('2027-01-04T03:30:00Z')).label, '開場', '12:30')
assert.equal(commoditySession(at('2027-01-11T02:30:00Z')).label, '閉場', '祝日の 11:30')

// 上の帯は曜日と時刻だけで決めない（休場日のカレンダーを通す）。表示だけに使い、鮮度の判定（lib/server）には使わない
const header = readFileSync('components/layout/Header.tsx', 'utf8')
assert.match(header, /tseSession\(now\)/)
assert.match(header, /nyseSession\(now\)/)
assert.doesNotMatch(header, /getDay\(\)/)
assert.match(header, /state === 'holiday' \|\| marketStatus\?\.state === 'break'\n\s+\? 'var\(--color-text-tertiary\)'/, '昼休みは休場と同じ色')
// 狭い幅では状態の札の略号（JP・US・COM）を見せず読み上げに残す。日付の札の略号は変えない（1/2 の幅 390 の撮影で「開場 短縮」がはみ出した）
assert.match(header, /className="header-market-short-label max-sm:sr-only">\{isCommodityArea \? 'COM'/)
assert.match(header, /className="header-market-short-label">\{clocks\.shortDate/)
for (const name of readdirSync('lib/server')) {
  if (!name.endsWith('.ts')) continue
  assert.doesNotMatch(readFileSync(join('lib/server', name), 'utf8'), /@\/lib\/market-session/, `${name} は market-session を使わない`)
}

console.log('market-session tests passed')
