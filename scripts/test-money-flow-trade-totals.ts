// お金の流れ PR-B: trade receivables and payables as a whole (rule A), and the turnover days that need a whole.
//
// fixtures/edinet-money-flow/trade-lines-149.json.gz holds, for each of the 149 kept filings (the 97-company trial
// and the 8 large companies, latest period, read from their kept copies by parser v4 at cc9ebda), the whole line
// and the parts as stored, and the lines of the balance sheet itself: the standard elements its presentation
// linkbase (_pre.xml) places on the statement, with their values in the statement's context. No DB.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import { tradeTotal, tradeTurnoverDays, type TradeLine, type TradeSide } from '@/lib/money-flow-trade-totals'

type Side = { whole: TradeLine | null; parts: Partial<Record<DetailedFinancialMetric, TradeLine>>; statementLines: Record<string, number> }
type Filing = { docID: string; ticker: string; standard: string; receivables: Side; payables: Side }

const filings: Filing[] = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(process.cwd(), 'fixtures/edinet-money-flow/trade-lines-149.json.gz'))).toString('utf8'))
assert.equal(filings.length, 149)
const WHOLE = { receivables: 'accounts_receivable', payables: 'accounts_payable' } as const
const linesOf = (side: Side, which: TradeSide) => ({ ...side.parts, ...(side.whole ? { [WHOLE[which]]: side.whole } : {}) })

const summary: Record<string, Record<string, number>> = {}
for (const which of ['receivables', 'payables'] as const) {
  const counts = { complete: 0, partial: 0, none: 0 }
  for (const filing of filings) {
    const side = filing[which]
    const total = tradeTotal(which, linesOf(side, which))
    counts[total.status] += 1
    // A complete total is the sum of the balance sheet's own lines: never a wrong whole.
    if (total.status === 'complete') {
      const statement = Object.values(side.statementLines).reduce((sum, value) => sum + value, 0)
      assert.equal(total.value, statement, `${filing.ticker} ${filing.docID} ${which}: ${total.value} is not the balance sheet's ${statement}`)
    } else {
      assert.equal(total.value, null, `${filing.ticker} ${which}: a partial total gives no whole`)
      assert.equal(tradeTurnoverDays(total, 1_000_000), null, `${filing.ticker} ${which}: no turnover days without a whole`)
    }
  }
  summary[which] = counts
}
assert.deepEqual(summary, { receivables: { complete: 119, partial: 19, none: 11 }, payables: { complete: 146, partial: 1, none: 2 } })

// The filings where "the whole line plus the other parts" did not give the balance sheet's total (4 and 1) are
// partial, each for its own reason.
const of = (ticker: string) => filings.find((filing) => filing.ticker === ticker)!
const partialBecause = (ticker: string, which: TradeSide) => {
  const total = tradeTotal(which, linesOf(of(ticker)[which], which))
  assert.equal(total.status, 'partial', `${ticker} ${which}`)
  return total.reason
}
// 1848 and 1720: the construction line 受取手形・完成工事未収入金等 holds the contract assets (a note splits it).
assert.equal(partialBecause('1848', 'receivables'), 'part_place_unknown')
assert.equal(partialBecause('1720', 'receivables'), 'part_place_unknown')
// 1382: 売掛金 alone, and a contract asset of 1.25 million yen in a note only (it sits in another line).
assert.equal(of('1382').receivables.parts.contract_assets?.value, 1_250_000)
assert.equal(partialBecause('1382', 'receivables'), 'part_place_unknown')
// 4494: standalone IFRS and Japanese GAAP statements in one context; the IFRS line meets a Japanese GAAP part.
assert.equal(partialBecause('4494', 'receivables'), 'mixed_standards')
assert.equal(partialBecause('4494', 'payables'), 'mixed_standards')
// 4771: the whole read is the note's 売掛金, while the statement shows 売掛金及び契約資産: partial too.
assert.equal(partialBecause('4771', 'receivables'), 'part_place_unknown')

// Parts are added only when they are lines of their own beside the whole line.
// 1972 (standalone): 買掛金 2,571 + 工事未払金 1,400 + 電子記録債務 3,414 million yen.
const sanko = tradeTotal('payables', linesOf(of('1972').payables, 'payables'))
assert.equal(sanko.status, 'complete')
assert.equal(sanko.value, 7_385_000_000)
assert.deepEqual(sanko.parts.map((part) => part.metric).sort(), ['accounts_payable_for_construction_contracts', 'electronically_recorded_obligations'])
// 3981 shows 受取手形 and 売掛金 as two lines; the whole read is 売掛金, and 受取手形 is added.
const twoLines = tradeTotal('receivables', linesOf(of('3981').receivables, 'receivables'))
assert.equal(twoLines.value, 14_660_000 + 3_139_921_000)
// A note splitting the whole line adds nothing: キーエンス's 受取手形及び売掛金 379,590 million yen is split in a
// note into 受取手形 68,535 and 売掛金 311,054.
const keyence = tradeTotal('receivables', linesOf(of('6861').receivables, 'receivables'))
assert.equal(keyence.value, of('6861').receivables.whole?.value)
assert.deepEqual(keyence.parts, [])

// No whole line: partial when there are parts, none when there is nothing.
assert.equal(tradeTotal('receivables', { notes_receivable_trade: { value: 1, sourceConcept: 'NotesReceivableTrade' } }).reason, 'no_whole_line')
assert.equal(tradeTotal('payables', {}).status, 'none')
// A whole line of an element the table does not know is not taken as the whole.
assert.equal(tradeTotal('payables', { accounts_payable: { value: 5, sourceConcept: 'SomethingElsePayable' } }).reason, 'unknown_whole_line')

// Turnover days need a complete whole and a positive flow.
const complete = tradeTotal('payables', { accounts_payable: { value: 73, sourceConcept: 'NotesAndAccountsPayableTrade' } })
assert.equal(tradeTurnoverDays(complete, 365), 73)
assert.equal(tradeTurnoverDays(complete, 0), null)
assert.equal(tradeTurnoverDays(complete, null), null)
assert.equal(tradeTurnoverDays(complete, Number.NaN), null)

console.log(JSON.stringify({ ok: true, ...summary }))
