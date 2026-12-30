// お金の流れ PR-B: trade receivables and payables as a whole (rule A), and the turnover days that need a whole.
//
// fixtures/edinet-money-flow/trade-lines-149.json.gz holds, for each of the 149 kept filings (the 97-company trial
// and the 8 large companies, read from their kept copies by parser v4 at c22b544), the whole line and the parts as
// stored (the element as a QName), and the lines of the balance sheet itself: the standard elements its
// presentation linkbase (_pre.xml) places on the statement (statementLines), and the company's own elements there
// whose Japanese label (_lab.xml) reads as a trade receivable or payable (ownLines), with their values in the
// statement's context. Made by a script outside the repository from the kept copies; no DB.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import { tradeTotal, tradeTurnoverDays, type TradeLine, type TradeSide } from '@/lib/money-flow-trade-totals'

type Side = { whole: TradeLine | null; parts: Partial<Record<DetailedFinancialMetric, TradeLine>>
  statementLines: Record<string, number>; ownLines: Record<string, number> }
type Filing = { docID: string; ticker: string; standard: string; receivables: Side; payables: Side }

const filings: Filing[] = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(process.cwd(), 'fixtures/edinet-money-flow/trade-lines-149.json.gz'))).toString('utf8'))
assert.equal(filings.length, 149)
const WHOLE = { receivables: 'accounts_receivable', payables: 'accounts_payable' } as const
const linesOf = (side: Side, which: TradeSide) => ({ ...side.parts, ...(side.whole ? { [WHOLE[which]]: side.whole } : {}) })
const of0 = (docID: string) => filings.find((filing) => filing.docID === docID)!

const summary: Record<string, Record<string, number>> = {}
const withOther: Record<string, number> = { receivables: 0, payables: 0 }
// The balance sheet's lines of a side (owner decision 2026-12-28): where the table cannot tell whether a part stands
// beside the whole line, they do.
const shownOf = (side: Side) => [...Object.keys(side.statementLines), ...Object.keys(side.ownLines)]
const byTable: Record<string, Record<string, number>> = {}
for (const which of ['receivables', 'payables'] as const) {
  const counts = { complete: 0, partial: 0, none: 0 }
  const tableCounts = { complete: 0, partial: 0, none: 0 }
  for (const filing of filings) {
    const side = filing[which]
    const table = tradeTotal(which, linesOf(side, which))
    const total = tradeTotal(which, linesOf(side, which), shownOf(side))
    tableCounts[table.status] += 1
    counts[total.status] += 1
    // A total the table makes is not changed by the statement's lines.
    if (table.status === 'complete') assert.deepEqual(total, table, `${filing.docID} ${which}`)
    // 「その他を含む」: the IFRS lines …及びその他の債権 (債務) and no other.
    assert.equal(total.includesOther, /^TradeAndOther\w*IFRS$/.test(side.whole?.sourceConcept.split(':').at(-1) ?? ''), `${filing.docID} ${which}`)
    if (total.status === 'complete' && total.includesOther) withOther[which] += 1
    // A complete total is made of exactly the balance sheet's lines: the same lines (no line counted twice, as a
    // subtotal and its breakdown would be), the same sum, and no company-specific line it could not read.
    if (total.status === 'complete') {
      const statement = Object.values(side.statementLines).reduce((sum, value) => sum + value, 0)
      assert.equal(total.value, statement, `${filing.ticker} ${filing.docID} ${which}: ${total.value} is not the balance sheet's ${statement}`)
      const used = [total.whole!, ...total.parts].map((line) => line.sourceConcept.split(':').at(-1)).sort()
      assert.deepEqual(used, Object.keys(side.statementLines).sort(), `${filing.ticker} ${filing.docID} ${which}: lines`)
      assert.deepEqual(side.ownLines, {}, `${filing.ticker} ${filing.docID} ${which}: a company-specific line`)
    } else {
      assert.equal(total.value, null, `${filing.ticker} ${which}: a partial total gives no whole`)
      assert.equal(tradeTurnoverDays(total, 1_000_000), null, `${filing.ticker} ${which}: no turnover days without a whole`)
    }
  }
  summary[which] = counts
  byTable[which] = tableCounts
}
// By the table alone, 10 of the receivables partial are IFRS lines with a contract asset beside them (what an IFRS line
// holds is the company's to say), and 3 of the payables partial are construction lines ending in 等 (支払手形・工事未払金等)
// with 電子記録債務 beside them. Their balance sheets show those as lines of their own: with the statement's lines,
// 23 and 3 more are complete (each the sum of the balance sheet's lines, checked above).
assert.deepEqual(byTable, { receivables: { complete: 109, partial: 29, none: 11 }, payables: { complete: 143, partial: 4, none: 2 } })
assert.deepEqual(summary, { receivables: { complete: 132, partial: 6, none: 11 }, payables: { complete: 146, partial: 1, none: 2 } })
// IFRS …及びその他の… lines are complete, with the mark (owner decision 2026-12-27): 34 and 45 of the complete totals,
// and 9 more of the receivables with their contract assets (186A, 5255, 7011, 7012 ×5, 8056).
assert.deepEqual(withOther, { receivables: 43, payables: 45 })
// 日立製作所 (S100YGBO) shows 買入債務 (TradePayables3CLIFRS): complete, without the mark.
const hitachi = tradeTotal('payables', linesOf(of0('S100YGBO').payables, 'payables'))
assert.deepEqual([hitachi.status, hitachi.includesOther], ['complete', false])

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
// 1848, 1720 and 1420: 電子記録債務 beside 支払手形・工事未払金等 is not added.
for (const ticker of ['1848', '1720', '1420']) {
  assert.ok(of(ticker).payables.parts.electronically_recorded_obligations, ticker)
  assert.equal(partialBecause(ticker, 'payables'), 'part_place_unknown')
}
// The table's total with the balance sheet's lines given (Codex PRB-r5 3): a line of the side the parser does not read
// leaves it partial (made up: 受取手形及び売掛金 beside a 契約資産 line not read; an IFRS line beside 契約資産).
// 設備関係 and non-current look-alikes are not trade lines (3896, 6666: ElectronicallyRecordedObligationsFacilitiesCL;
// 5482: TradeAndOtherReceivablesNCAIFRS), and a whole line the look-alikes miss is the check's to place (9110).
const notesAndAccounts = { accounts_receivable: { value: 9, sourceConcept: 'jppfs_cor:NotesAndAccountsReceivableTrade' } }
assert.equal(tradeTotal('receivables', notesAndAccounts, ['NotesAndAccountsReceivableTrade']).value, 9)
assert.deepEqual([tradeTotal('receivables', notesAndAccounts, ['NotesAndAccountsReceivableTrade', 'ContractAssets'])].map((total) => [total.status, total.reason, total.value]),
  [['partial', 'unread_line', null]])
const ifrsLine = { accounts_receivable: { value: 7, sourceConcept: 'jpigp_cor:TradeAndOtherReceivablesCAIFRS' } }
assert.equal(tradeTotal('receivables', ifrsLine, ['TradeAndOtherReceivablesCAIFRS', 'ContractAssetsCAIFRS']).reason, 'unread_line')
assert.equal(tradeTotal('receivables', ifrsLine, ['TradeAndOtherReceivablesCAIFRS', 'TradeAndOtherReceivablesNCAIFRS']).value, 7)
assert.equal(tradeTotal('payables', { accounts_payable: { value: 5, sourceConcept: 'jppfs_cor:NotesAndAccountsPayableTrade' } },
  ['NotesAndAccountsPayableTrade', 'ElectronicallyRecordedObligationsFacilitiesCL']).value, 5)
assert.equal(tradeTotal('payables', { accounts_payable: { value: 3, sourceConcept: 'jppfs_cor:NotesAndOperatingAccountsPayableTrade' } }, []).value, 3)
// Where the table cannot place a part, the look-alikes are left out as well (Codex PRB-r6 4; made up: 受取手形・完成工事未収入金等
// and 売掛金 both on the statement, beside a non-current line).
assert.deepEqual([tradeTotal('receivables', {
  accounts_receivable: { value: 10, sourceConcept: 'jppfs_cor:NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS' },
  accounts_receivable_trade: { value: 3, sourceConcept: 'jppfs_cor:AccountsReceivableTrade' },
}, ['NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS', 'AccountsReceivableTrade', 'LongTermAccountsReceivableNCA'])]
  .map((total) => [total.status, total.value]), [['complete', 13]])

// 売掛金 next to 受取手形・完成工事未収入金等 may be in it or a line of its own (no such filing among the 149).
assert.equal(tradeTotal('receivables', {
  accounts_receivable: { value: 10, sourceConcept: 'jppfs_cor:NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS' },
  accounts_receivable_trade: { value: 3, sourceConcept: 'jppfs_cor:AccountsReceivableTrade' },
}).reason, 'part_place_unknown')
// 4771: the whole read is the note's 売掛金, while the statement shows 売掛金及び契約資産: partial too.
assert.equal(partialBecause('4771', 'receivables'), 'part_place_unknown')

// With the balance sheet's lines (owner decision 2026-12-28). 1720: its one line 受取手形・完成工事未収入金等; the
// contract assets and the notes in a note only are not added. 1382: 売掛金 alone. 1848: 電子記録債務 beside the line.
const shown = (ticker: string, which: TradeSide) => tradeTotal(which, linesOf(of(ticker)[which], which), shownOf(of(ticker)[which]))
assert.deepEqual([shown('1720', 'receivables').value, shown('1720', 'receivables').parts], [of('1720').receivables.whole!.value, []])
assert.deepEqual([shown('1382', 'receivables').value, shown('1382', 'receivables').parts], [515_784_000, []])
assert.deepEqual(shown('1848', 'payables').parts.map((part) => part.metric), ['electronically_recorded_obligations'])
// Still partial: 4771 (the whole is a note's value), 4494 (two standards), 1972 (a company-specific line).
for (const [ticker, which] of [['4771', 'receivables'], ['4494', 'receivables'], ['4494', 'payables'], ['1972', 'receivables']] as const) {
  assert.equal(shown(ticker, which).status, 'partial', `${ticker} ${which}`)
}
// A part the whole line holds, shown beside it as well, is the whole and its breakdown: no total. 1848's values, as if
// its 受取手形 were a line of the balance sheet next to 受取手形・完成工事未収入金等 and a contract asset.
const construction = {
  accounts_receivable: { value: 21_719_000_000, sourceConcept: 'jppfs_cor:NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS' },
  notes_receivable_trade: { value: 769_000_000, sourceConcept: 'jppfs_cor:NotesReceivableTrade' },
  contract_assets: { value: 17_667_000_000, sourceConcept: 'jppfs_cor:ContractAssets' },
}
const constructionLines = ['NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS', 'NotesReceivableTrade', 'ContractAssets']
assert.equal(tradeTotal('receivables', construction, constructionLines).status, 'partial')
// A line of the balance sheet not read (an own line, by its label) leaves the side partial.
assert.equal(tradeTotal('receivables', construction, [constructionLines[0], constructionLines[2], '完成工事未収入金']).status, 'partial')
assert.equal(tradeTotal('receivables', construction, [constructionLines[0], constructionLines[2]]).value, 21_719_000_000 + 17_667_000_000)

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

// The company-specific lines the rule cannot read: where one is on the balance sheet, the total is not complete.
assert.deepEqual(Object.keys(of('1972').receivables.ownLines), ['完成工事未収入金及び契約資産', '完成工事未収入金'])
assert.equal(tradeTotal('receivables', linesOf(of('1972').receivables, 'receivables')).status, 'partial')
assert.equal(filings.filter((filing) => Object.keys(filing.receivables.ownLines).length > 0).length, 14)

// The elements are stored as QNames; a bare name is read the same way.
assert.equal(of('6861').receivables.whole?.sourceConcept, 'jppfs_cor:NotesAndAccountsReceivableTrade')
assert.equal(tradeTotal('payables', { accounts_payable: { value: 9, sourceConcept: 'NotesAndAccountsPayableTrade' } }).value, 9)

// No whole line: partial when there are parts, none when there is nothing.
assert.equal(tradeTotal('receivables', { notes_receivable_trade: { value: 1, sourceConcept: 'jppfs_cor:NotesReceivableTrade' } }).reason, 'no_whole_line')
assert.equal(tradeTotal('payables', {}).status, 'none')
// A whole line of an element the table does not know is not taken as the whole.
assert.equal(tradeTotal('payables', { accounts_payable: { value: 5, sourceConcept: 'jppfs_cor:SomethingElsePayable' } }).reason, 'unknown_whole_line')

// Turnover days need a complete whole, a positive flow and a positive year.
const complete = tradeTotal('payables', { accounts_payable: { value: 73, sourceConcept: 'jppfs_cor:NotesAndAccountsPayableTrade' } })
assert.equal(tradeTurnoverDays(complete, 365), 73)
for (const flow of [0, -1, null, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(tradeTurnoverDays(complete, flow), null)
for (const days of [0, -365, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(tradeTurnoverDays(complete, 365, days), null)
for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(tradeTurnoverDays({ ...complete, value }, 365), null)

console.log(JSON.stringify({ ok: true, ...summary }))
