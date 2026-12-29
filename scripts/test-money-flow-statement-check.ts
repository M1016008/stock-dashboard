// お金の流れ PR-B, B-1 (owner decision 2026-12-27): whether what the diagrams take from a filing is made of the
// lines of its statements, read from the kept presentation and label linkbases after the ingestion.
//
// fixtures/edinet-money-flow/linkbases/ holds the kept _pre.xml and _lab.xml of four real filings, cut down to the
// statement roles and the labels of the company's own elements on them: S100YD7J (7741 HOYA, 2026-03, IFRS, a
// correction), S100YCWL (1972, 2026-03, standalone statements only), S100YIXJ (4771, consolidated) and, added on
// 2026-12-28, S100YAUO (4005, 2026-03, IFRS, 持分法 above 営業利益). The numbers of S100YD7J and S100YAUO are their
// copies in fixtures/edinet-money-flow; the trade lines of 1972 and 4771 are their rows in trade-lines-149.json.gz. statement-lines-149.json.gz holds, for each of the 149 kept filings and the scope of its
// statements, what readStatementLines and readCompanyLabels give for the balance sheet: the standard trade elements on
// it, and the company's own elements whose label reads as a trade line, with whether they carry a value in a context
// of that scope (elementsWithValue on the filing's numbers); and for inventories, the inventory-like lines on it
// (standard, and own with their labels), the inventory values the parser read, and the balance sheet's own values
// of those lines at each period end. Both were made on 2026-12-27 by a script outside the
// repository from the kept copies (the 149 filings of the PR-A trial, downloaded through the EDINET API); no DB.
// statement-lines-149.json.gz was made again on 2026-12-28 with the parser's version 6 (the inventory values read
// gained 商品, 製品, 原材料, 貯蔵品, …: 113 values of 35 filings; nothing else in it changed).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

import { parseEdinetDetailedFinancialFacts, type DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'
import { XbrlFactReader } from '@/lib/edinet-xbrl-facts'
import type { ConsolidationScope } from '@/lib/financial-foundation'
import {
  checkMoneyFlowStatements, elementEnds, elementsWithValue, filingInventoryTotals, filingTradeTurnover, MONEY_FLOW_STATEMENT_CHECK_VERSION, readCompanyLabels, readStatementLines, sumParts, tradeCheckAllowsTurnover, withSumParts,
  type CheckFact, type ScopeStatements, type TradeCheck,
} from '@/lib/money-flow-statement-check'
import type { TradeLine, TradeSide } from '@/lib/money-flow-trade-totals'

const FIXTURES = path.join(process.cwd(), 'fixtures/edinet-money-flow')
const gunzip = (file: string) => zlib.gunzipSync(fs.readFileSync(path.join(FIXTURES, file))).toString('utf8')
const SIDES = ['receivables', 'payables'] as const
const WHOLE = { receivables: 'accounts_receivable', payables: 'accounts_payable' } as const
const noValues = (): Record<ConsolidationScope, Set<string>> => ({ consolidated: new Set(), standalone: new Set() })

type Side = { whole: TradeLine | null; parts: Partial<Record<DetailedFinancialMetric, TradeLine>> }
type TradeRow = { docID: string; ticker: string; scope: ConsolidationScope; receivables: Side; payables: Side }
const tradeRows: TradeRow[] = JSON.parse(gunzip('trade-lines-149.json.gz'))
const tradeFacts = (row: TradeRow, drop: DetailedFinancialMetric[] = []): CheckFact[] => SIDES.flatMap((side) => (
  Object.entries({ ...row[side].parts, ...(row[side].whole ? { [WHOLE[side]]: row[side].whole } : {}) }) as Array<[DetailedFinancialMetric, TradeLine]>
).filter(([metric]) => !drop.includes(metric)).map(([metric, line]) => ({
  metric, value: line.value, sourceConcept: line.sourceConcept, periodEnd: 'current', consolidationScope: row.scope, derivationMethod: null,
})))

// 1. HOYA (S100YD7J): the IFRS trade lines are on the statement of financial position; the equity-method line of the
// income statement is the company's own element, so the standard one read comes from the segment note, as does
// interest expense.
{
  const reader = new XbrlFactReader(gunzip('S100YD7J.xbrl.gz'))
  const facts = parseEdinetDetailedFinancialFacts(reader, {
    ticker: '7741', documentId: 'S100YD7J', publishedAt: '2026-06-17T00:00:00', periodEnd: '2026-03-31', documentType: '130',
  })
  const statements = readStatementLines(gunzip('linkbases/S100YD7J.pre.xml.gz'))
  // A value the parser added up is checked by its parts (as the job does: withSumParts on the filing's numbers).
  const result = checkMoneyFlowStatements({ facts: withSumParts(facts, reader.facts), statements, labels: readCompanyLabels(gunzip('linkbases/S100YD7J.lab.xml.gz')), ownElementsWithValue: noValues() })
  assert.equal(result.version, MONEY_FLOW_STATEMENT_CHECK_VERSION)
  const consolidated = result.scopes.consolidated!
  assert.deepEqual(consolidated.statements, { balance_sheet: true, income: true, cash_flows: true })
  assert.deepEqual(consolidated.trade.receivables, { status: 'matched', elements: ['TradeAndOtherReceivables2CAIFRS'], notOnStatement: [], ownLines: [] })
  assert.deepEqual(consolidated.trade.payables, { status: 'matched', elements: ['TradeAndOtherPayables2CLIFRS'], notOnStatement: [], ownLines: [] })
  assert.deepEqual(consolidated.notOnStatement, [
    { metric: 'equity_method_profit_loss', element: 'ShareOfProfitLossOfInvestmentsAccountedForUsingEquityMethodIFRS' },
    { metric: 'interest_expense', element: 'InterestExpensesIFRS' },
  ])
  // A value the parser only turned positive (設備投資, absolute_cash_outflow) keeps its element and is checked like the
  // others (Codex 2026-12-29): its real ones are on the cash flow statement; one from an element of a note is not.
  const capexParts = facts.filter((fact) => fact.derivationMethod === 'absolute_cash_outflow' && fact.consolidationScope === 'consolidated')
  assert.ok(capexParts.length > 0)
  const noted = { ...capexParts[0], sourceConcept: 'jpigp_cor:CapitalExpendituresNoteIFRS' }
  assert.deepEqual(checkMoneyFlowStatements({ facts: [...facts, noted], statements, labels: new Map(), ownElementsWithValue: noValues() })
    .scopes.consolidated!.notOnStatement.filter((item) => item.metric === noted.metric), [{ metric: noted.metric, element: 'CapitalExpendituresNoteIFRS' }])
  // A value the parser added up names no element of its own (Codex PRB-r5 2): its parts are found from its inputs,
  // among the rows stored and the filing's facts. 日産自動車 (S100YH2B): 短期借入金 + 1年内返済予定の長期借入金.
  const nissan = new XbrlFactReader(gunzip('S100YH2B.xbrl.gz'))
  const nissanFacts = parseEdinetDetailedFinancialFacts(nissan, {
    ticker: '7201', documentId: 'S100YH2B', publishedAt: '2026-06-24T00:00:00', periodEnd: '2026-03-31', documentType: '120',
  })
  const debt = withSumParts(nissanFacts, nissan.facts)
    .find((fact) => fact.metric === 'short_term_debt' && fact.consolidationScope === 'consolidated' && fact.periodEnd === '2026-03-31')!
  assert.deepEqual([debt.sourceConcept, debt.parts], ['short_term_debt', ['jppfs_cor:ShortTermLoansPayable', 'jppfs_cor:CurrentPortionOfLongTermLoansPayable']])
  // Its parts among the rows of another value (有利子負債 adds up 短期借入金 and others), and none found without the filing.
  const nissanDebt = withSumParts(nissanFacts, nissan.facts)
    .find((fact) => fact.metric === 'interest_bearing_debt' && fact.consolidationScope === 'consolidated' && fact.periodEnd === '2026-03-31')!
  assert.deepEqual(nissanDebt.parts?.slice(0, 2), debt.parts)
  assert.equal(sumParts(debt, nissanFacts, []), null)
  // On a balance sheet with both lines it is a statement's value; with one of them on none of the statements (a note),
  // or with its parts not known, it is not (named by its metric), and the diagrams leave it out. Before the fix a value
  // added up was never looked at.
  const debtOff = (lines: string[], parts: string[] | null | undefined) => checkMoneyFlowStatements({
    facts: [{ ...debt, parts }], labels: new Map(), ownElementsWithValue: noValues(),
    statements: { consolidated: { standard: { balance_sheet: new Set(lines), income: new Set(), cash_flows: new Set() }, companyBalanceSheet: new Set() } },
  }).scopes.consolidated!.notOnStatement
  const both = ['ShortTermLoansPayable', 'CurrentPortionOfLongTermLoansPayable']
  assert.deepEqual(debtOff(both, debt.parts), [])
  for (const [lines, parts] of [[both.slice(0, 1), debt.parts], [both, null], [both, undefined]] as const) {
    assert.deepEqual(debtOff([...lines], parts === undefined ? undefined : parts === null ? null : [...parts]), [{ metric: 'short_term_debt', element: 'short_term_debt' }])
  }
  // A line of the side the balance sheet shows and the parser does not read (Codex PRB-r5 3): HOYA's receivables with a
  // 契約資産 line beside 営業債権及びその他の債権 (made up) are partial, so no days; before the fix they were complete.
  const withContractAssets = { ...result, scopes: { ...result.scopes, consolidated: { ...consolidated, itemLines: {
    '2026-03-31': { receivables: ['TradeAndOtherReceivables2CAIFRS', 'ContractAssetsCAIFRS'] } } } } }
  const unreadLine = filingTradeTurnover(facts, 'consolidated', withContractAssets).find((item) => item.periodEnd === '2026-03-31' && item.side === 'receivables')!
  assert.deepEqual([unreadLine.total.status, unreadLine.total.reason, unreadLine.days, unreadLine.reason], ['partial', 'unread_line', null, 'total_not_complete'])
  assert.ok(statements.consolidated!.standard.income.has('OtherIncomeIFRS'))
  assert.ok(!statements.consolidated!.standard.income.has('ShareOfProfitLossOfInvestmentsAccountedForUsingEquityMethodIFRS'))
  assert.equal(tradeCheckAllowsTurnover(result, 'consolidated', 'receivables'), true)
  assert.equal(tradeCheckAllowsTurnover({ ...result, version: 'money-flow-statement-check-v0' as typeof MONEY_FLOW_STATEMENT_CHECK_VERSION }, 'consolidated', 'receivables'), false)
  assert.equal(tradeCheckAllowsTurnover(null, 'consolidated', 'receivables'), false)
  // Turnover days from the filing itself: each period's total and the sales (cost of sales) of the year ending then.
  // HOYA's consolidated income statement (IFRS, by nature) has no cost of sales line, so payables have no days.
  const turnover = filingTradeTurnover(facts, 'consolidated', result)
  assert.deepEqual(turnover.map((item) => `${item.periodEnd} ${item.side} ${item.total.value} ${item.flow?.value ?? '-'} ${item.reason}`), [
    '2026-03-31 receivables 209613000000 947749000000 null', '2026-03-31 payables 68831000000 - no_flow',
    '2025-03-31 receivables 177145000000 866032000000 null', '2025-03-31 payables 68996000000 - no_flow',
  ])
  assert.equal(turnover[0].days, (209_613_000_000 / 947_749_000_000) * 365)
  assert.equal(turnover[0].total.includesOther, true)
  assert.equal(turnover[0].flow?.sourceConcept, 'jpigp_cor:RevenueIFRS')
  // Standalone (Japanese GAAP): 買掛金 25,812 against 売上原価 116,088 million yen. The cost of sales is stored with the
  // filing's standard (IFRS) but is a Japanese GAAP line, as the element says.
  const standalone = filingTradeTurnover(facts, 'standalone', result)
  const standalonePayables = standalone.find((item) => item.periodEnd === '2026-03-31' && item.side === 'payables')!
  assert.equal(facts.find((fact) => fact.consolidationScope === 'standalone' && fact.metric === 'cost_of_sales')?.accountingStandard, 'IFRS')
  assert.equal(standalonePayables.days, (25_812_000_000 / 116_088_000_000) * 365)
  // No check, or sales read from an element on no statement: no days.
  assert.ok(filingTradeTurnover(facts, 'consolidated', null).every((item) => item.days === null && item.reason !== null))
  assert.equal(filingTradeTurnover(facts, 'consolidated', null)[0].reason, 'not_checked')
  const revenueOffStatement = { ...result, scopes: { ...result.scopes, consolidated: { ...consolidated, notOnStatement: [{ metric: 'filed_revenue' as const, element: 'RevenueIFRS' }] } } }
  assert.equal(filingTradeTurnover(facts, 'consolidated', revenueOffStatement)[0].reason, 'flow_not_on_statement')
  // Sales of the other standard in the same scope and period (as in 4494's statements, S100Y6VZ) are not taken:
  // HOYA's standalone 売上高 put first among the consolidated facts.
  const japaneseSales = facts.find((fact) => fact.consolidationScope === 'standalone' && fact.metric === 'filed_revenue' && fact.periodEnd === '2026-03-31')!
  const mixed = filingTradeTurnover([{ ...japaneseSales, consolidationScope: 'consolidated' }, ...facts], 'consolidated', result)[0]
  assert.equal(mixed.flow?.sourceConcept, 'jpigp_cor:RevenueIFRS')
  // A year of another length is used as filed (a nine-month period: 274 days).
  const shortYear = facts.map((fact) => fact.periodStart != null && fact.periodEnd === '2026-03-31' && fact.consolidationScope === 'consolidated'
    ? { ...fact, periodStart: '2025-07-01' } : fact)
  const short = filingTradeTurnover(shortYear, 'consolidated', result)[0]
  assert.deepEqual([short.flow?.days, short.days], [274, (209_613_000_000 / 947_749_000_000) * 274])
  // Sales of the nine months beside those of the year, at one end (Codex PRB-r5 4): which is the year is not told, so
  // no flow and no days, in either order of the rows. Before the fix the first row was taken.
  const nineMonths = { ...facts.find((fact) => fact.metric === 'filed_revenue' && fact.periodEnd === '2026-03-31' && fact.consolidationScope === 'consolidated')!,
    periodStart: '2025-07-01', value: 700_000_000_000 }
  for (const rows of [[nineMonths, ...facts], [...facts, nineMonths]]) {
    const both = filingTradeTurnover(rows, 'consolidated', result)[0]
    assert.deepEqual([both.periodEnd, both.side, both.flow, both.days, both.reason], ['2026-03-31', 'receivables', null, null, 'no_flow'])
  }
  // Laid out under none of the statement roles: nothing of it counts as checked.
  const none = checkMoneyFlowStatements({ facts, statements: {}, labels: new Map(), ownElementsWithValue: noValues() }).scopes.consolidated!
  assert.deepEqual(none.statements, { balance_sheet: false, income: false, cash_flows: false })
  assert.deepEqual([none.trade.receivables.status, none.trade.payables.status], ['no_statement', 'no_statement'])
  assert.equal(none.inventories.status, 'no_statement')
  // Elements with a value, by scope: the IFRS line is consolidated only; the same fact at 0, or under a segment, is not.
  const valued = elementsWithValue(reader.facts)
  assert.ok(valued.consolidated.has('TradeAndOtherReceivables2CAIFRS') && !valued.standalone.has('TradeAndOtherReceivables2CAIFRS'))
  const line = reader.facts.find((fact) => fact.localName === 'TradeAndOtherReceivables2CAIFRS' && fact.context?.dimensions.length === 0)!
  assert.ok(elementsWithValue([line]).consolidated.has('TradeAndOtherReceivables2CAIFRS'))
  assert.equal(elementsWithValue([{ ...line, numericValue: 0 }]).consolidated.size, 0)
  // A segment context of the filing (Prior1YearDuration_…LifeCareMember, under OperatingSegmentsAxis).
  const segment = reader.facts.find((fact) => fact.context?.dimensions.some((item) => /OperatingSegmentsAxis$/.test(item.dimension)))!.context!
  assert.equal(segment.consolidation, 'consolidated')
  assert.equal(elementsWithValue([{ ...line, context: segment }]).consolidated.size, 0)

  // The lines that look like each item of the diagrams, by period end (owner decision 2026-12-28: a missing item with
  // such a line is 「本表に行はあるが、読めていない」). A line with a value in the year before only (as 3981's 自己株式の
  // 取得, S100XUQE: 「－」 in 2026-03) is not listed for the year it shows nothing: HOYA's 配当金の支払額 made so.
  const labels = readCompanyLabels(gunzip('linkbases/S100YD7J.lab.xml.gz'))
  const linesOf = (numbers: typeof reader.facts) => checkMoneyFlowStatements({
    facts, statements, labels, ownElementsWithValue: elementsWithValue(numbers), ends: elementEnds(numbers),
  }).scopes.consolidated!
  const hoya = linesOf(reader.facts)
  assert.deepEqual([hoya.itemLines['2026-03-31'].dividends, hoya.itemLines['2025-03-31'].dividends], [['DividendsPaidFinCFIFRS'], ['DividendsPaidFinCFIFRS']])
  const blankNow = linesOf(reader.facts.filter((fact) => !(fact.localName === 'DividendsPaidFinCFIFRS' && fact.context?.id === 'CurrentYearDuration')))
  assert.deepEqual([blankNow.itemLines['2026-03-31'].dividends, blankNow.itemLines['2025-03-31'].dividends], [undefined, ['DividendsPaidFinCFIFRS']])
  // HOYA shows no 営業利益 line: no place for 持分法 (it is read from the segment note besides). Nor without the ends.
  assert.equal(hoya.equityMethod, null)
  assert.deepEqual([consolidated.itemLines, consolidated.deductions], [{}, {}])
}

// 2. S100YIXJ (4771): the whole read is 売掛金 (AccountsReceivableTrade) from a note, while the balance sheet says
// 売掛金及び契約資産 (AccountsReceivableTradeAndContractAssets). As filed the total is partial (where its contract
// asset sits is not known); without that part it would be complete, and then the check finds the note.
{
  const row = tradeRows.find((item) => item.docID === 'S100YIXJ')!
  const statements = readStatementLines(gunzip('linkbases/S100YIXJ.pre.xml.gz'))
  const labels = readCompanyLabels(gunzip('linkbases/S100YIXJ.lab.xml.gz'))
  const asFiled = checkMoneyFlowStatements({ facts: tradeFacts(row), statements, labels, ownElementsWithValue: noValues() }).scopes.consolidated!
  assert.equal(asFiled.trade.receivables.status, 'nothing_read')
  assert.deepEqual(asFiled.trade.payables, { status: 'matched', elements: ['AccountsPayableTrade'], notOnStatement: [], ownLines: [] })
  const withoutPart = checkMoneyFlowStatements({ facts: tradeFacts(row, ['contract_assets']), statements, labels, ownElementsWithValue: noValues() })
  assert.deepEqual(withoutPart.scopes.consolidated!.trade.receivables,
    { status: 'not_on_statement', elements: ['AccountsReceivableTrade'], notOnStatement: ['AccountsReceivableTrade'], ownLines: [] })
  assert.equal(tradeCheckAllowsTurnover(withoutPart, 'consolidated', 'receivables'), false)
}

// 3. S100YCWL (1972): standalone statements only; the balance sheet has the company's own 完成工事未収入金及び契約資産
// beside the standard lines. As filed the total is partial; without the contract asset part it would be complete,
// and the own line keeps it from counting.
{
  const row = tradeRows.find((item) => item.docID === 'S100YCWL')!
  const statements = readStatementLines(gunzip('linkbases/S100YCWL.pre.xml.gz'))
  assert.deepEqual(Object.keys(statements), ['standalone'])
  const labels = readCompanyLabels(gunzip('linkbases/S100YCWL.lab.xml.gz'))
  const own = 'jpcrp030000-asr_E00109-000_AccountsReceivableFromCompletedConstructionContractsAndContractAssetsCA'
  // The standard label, not the verbose one (完成工事未収入金及び契約資産、流動資産).
  assert.equal(labels.get(own), '完成工事未収入金及び契約資産')
  const values = { consolidated: new Set<string>(), standalone: new Set(['AccountsReceivableFromCompletedConstructionContractsAndContractAssetsCA']) }
  const asFiled = checkMoneyFlowStatements({ facts: tradeFacts(row), statements, labels, ownElementsWithValue: values })
  assert.equal(asFiled.scopes.consolidated, undefined)
  assert.equal(asFiled.scopes.standalone!.trade.receivables.status, 'nothing_read')
  const withoutPart = checkMoneyFlowStatements({ facts: tradeFacts(row, ['contract_assets']), statements, labels, ownElementsWithValue: values })
  assert.deepEqual(withoutPart.scopes.standalone!.trade.receivables, {
    status: 'own_line', elements: ['AccountsReceivableTrade', 'ElectronicallyRecordedMonetaryClaimsOperatingCA', 'NotesReceivableTrade'],
    notOnStatement: [], ownLines: [{ id: own, label: '完成工事未収入金及び契約資産' }],
  })
  // An own line with no value in the scope does not count.
  const empty = checkMoneyFlowStatements({ facts: tradeFacts(row, ['contract_assets']), statements, labels, ownElementsWithValue: noValues() })
  assert.equal(empty.scopes.standalone!.trade.receivables.status, 'matched')
  // Its inventory lines: 未成工事支出金 and 材料貯蔵品 (standard, read from the parser's version 6) and its own
  // 製品及び半製品 (not read).
  const goods = 'jpcrp030000-asr_E00109-000_FinishedGoodsAndSemiFinishedGoodsCA'
  values.standalone.add('FinishedGoodsAndSemiFinishedGoodsCA')
  const inventory = checkMoneyFlowStatements({ facts: tradeFacts(row), statements, labels, ownElementsWithValue: values }).scopes.standalone!.inventories
  assert.deepEqual(inventory, {
    status: 'unread_line', elements: ['CostsOnUncompletedConstructionContractsCNS', 'RawMaterialsAndSuppliesCNS'], unread: [],
    ownLines: [{ id: goods, label: '製品及び半製品' }],
  })
}

// 4. The 149 kept filings.
{
  type LineRow = { docID: string; ticker: string; scope: ConsolidationScope; statements: Record<string, boolean> | null; balanceSheetTrade: string[]
    ownBalanceSheet: Array<{ id: string; label: string; hasValue: boolean }> }
  const lineRows: LineRow[] = JSON.parse(gunzip('statement-lines-149.json.gz'))
  assert.equal(lineRows.length, 149)
  const counts: Record<TradeSide, Record<TradeCheck['status'], number>> = {
    receivables: { matched: 0, not_on_statement: 0, own_line: 0, no_statement: 0, nothing_read: 0 },
    payables: { matched: 0, not_on_statement: 0, own_line: 0, no_statement: 0, nothing_read: 0 },
  }
  const notMatched: string[] = []
  for (const lines of lineRows) {
    const row = tradeRows.find((item) => item.docID === lines.docID && item.scope === lines.scope)!
    assert.ok(row, lines.docID)
    assert.ok(lines.statements?.balance_sheet && lines.statements.income, `${lines.docID}: a balance sheet and an income statement`)
    const scopeLines: ScopeStatements = {
      standard: { balance_sheet: new Set(lines.balanceSheetTrade), income: new Set(), cash_flows: new Set() },
      companyBalanceSheet: new Set(lines.ownBalanceSheet.map((item) => item.id)),
    }
    const values = noValues()
    for (const item of lines.ownBalanceSheet) if (item.hasValue) values[lines.scope].add(item.id.replace(/^[^_]+_[^_]+_/, ''))
    const result = checkMoneyFlowStatements({
      facts: tradeFacts(row), statements: { [lines.scope]: scopeLines },
      labels: new Map(lines.ownBalanceSheet.map((item) => [item.id, item.label])), ownElementsWithValue: values,
    })
    for (const side of SIDES) {
      const check = result.scopes[lines.scope]!.trade[side]
      counts[side][check.status] += 1
      if (check.status !== 'matched' && check.status !== 'nothing_read') notMatched.push(`${lines.docID}:${side}:${check.status}`)
    }
  }
  // Every complete total of the 149 (109 and 143, as in test-money-flow-trade-totals) is made of balance-sheet lines,
  // with no own trade line beside it; the rest have no whole (partial or no line).
  assert.deepEqual(counts, {
    receivables: { matched: 109, not_on_statement: 0, own_line: 0, no_statement: 0, nothing_read: 40 },
    payables: { matched: 143, not_on_statement: 0, own_line: 0, no_statement: 0, nothing_read: 6 },
  })
  assert.deepEqual(notMatched, [])

  // Inventories: the balance sheet's inventory-like lines (a wider net than the check's, own labels with provisions
  // too), the values the parser read, and the balance sheet's own values of those lines at each period end.
  type InventoryRow = LineRow & { balanceSheetInventory: string[]; ownInventory: Array<{ id: string; label: string; hasValue: boolean }>
    inventoryRead: Array<{ metric: DetailedFinancialMetric; sourceConcept: string; periodEnd: string; value: number }>
    inventoryStatement: Record<string, Record<string, number>> }
  const checks: Record<string, number> = {}
  const totals: Record<string, number> = {}
  const byStatus: Record<string, string[]> = {}
  for (const row of lineRows as InventoryRow[]) {
    const values = noValues()
    for (const item of row.ownInventory) if (item.hasValue) values[row.scope].add(item.id.replace(/^[^_]+_[^_]+_/, ''))
    const statements = { [row.scope]: {
      // 'Assets' stands for the rest of the balance sheet (every one of the 149 has one).
      standard: { balance_sheet: new Set(['Assets', ...row.balanceSheetInventory]), income: new Set<string>(), cash_flows: new Set<string>() },
      companyBalanceSheet: new Set(row.ownInventory.map((item) => item.id)),
    } }
    const facts: CheckFact[] = row.inventoryRead.map((item) => ({ ...item, consolidationScope: row.scope, derivationMethod: null }))
    // The trade lines stand for the rest of the filing's facts (the scope is checked only where it has facts).
    const others = tradeFacts(tradeRows.find((item) => item.docID === row.docID && item.scope === row.scope)!)
    const labels = new Map(row.ownInventory.map((item) => [item.id, item.label]))
    const result = checkMoneyFlowStatements({ facts: [...facts, ...others], statements, labels, ownElementsWithValue: values })
    const inventory = result.scopes[row.scope]?.inventories
    const status = inventory?.status ?? 'no_facts'
    checks[status] = (checks[status] ?? 0) + 1
    ;(byStatus[status] ??= []).push(row.ticker)
    for (const total of filingInventoryTotals(facts, row.scope, result)) {
      totals[total.status] = (totals[total.status] ?? 0) + 1
      if (total.status !== 'complete') continue
      // A complete total is the balance sheet's inventory lines of that column, every one of them.
      const statement = Object.values(row.inventoryStatement[total.periodEnd] ?? {}).reduce((sum, value) => sum + value, 0)
      assert.equal(total.value, statement, `${row.docID} ${total.periodEnd}`)
      assert.deepEqual(total.lines.map((line) => line.sourceConcept.split(':')[1]).sort(), Object.keys(row.inventoryStatement[total.periodEnd] ?? {}).sort())
    }
  }
  // 140 of the 149 balance sheets have only lines the parser reads (one whole line, or its breakdown: 商品及び製品・
  // 仕掛品・原材料及び貯蔵品, and from its version 6 商品・製品・原材料・貯蔵品・未成工事支出金・販売用不動産・その他の
  // 棚卸資産 too), and their 280 period totals are the balance sheet's own. Before version 6 it was 115 (230 totals)
  // and 28 with a line not read. Now 2 have such a line (1972, 7819: their own lines), 1 shows the whole beside parts
  // (4494: 棚卸資産 with 貯蔵品 and 仕掛品), 6 have none.
  assert.deepEqual(checks, { matched: 140, unread_line: 2, no_line: 6, whole_and_parts: 1 })
  assert.deepEqual(totals, { complete: 280, partial: 6 })
  assert.deepEqual([byStatus.unread_line, byStatus.whole_and_parts], [['1972', '7819'], ['4494']])
  assert.deepEqual(byStatus.no_line, ['186A', '7047', '9163', '4432', '2413', '7198'])
  // 3048 (商品保証引当金) and 5233 (製品補償引当金): a provision is not an inventory line.
  assert.ok(byStatus.matched.includes('3048') && byStatus.matched.includes('5233'))
  // 1972: its own 製品及び半製品 beside 未成工事支出金 and 材料貯蔵品; 7819: its own 商品 beside 貯蔵品.
  assert.ok(byStatus.unread_line.includes('1972') && byStatus.unread_line.includes('7819'))
  // キーエンス (6861) shows 棚卸資産 as one line: its breakdown in a note is not added.
  const keyence = (lineRows as InventoryRow[]).find((row) => row.docID === 'S100YAHE')!
  const keyenceFacts: CheckFact[] = keyence.inventoryRead.map((item) => ({ ...item, consolidationScope: keyence.scope, derivationMethod: null }))
  assert.ok(keyenceFacts.some((fact) => fact.metric === 'merchandise_and_finished_goods'))
  const keyenceStatements = (extra: string[]) => ({ consolidated: {
    standard: { balance_sheet: new Set(['Assets', ...keyence.balanceSheetInventory, ...extra]), income: new Set<string>(), cash_flows: new Set<string>() },
    companyBalanceSheet: new Set<string>(),
  } })
  const keyenceCheck = checkMoneyFlowStatements({ facts: keyenceFacts, statements: keyenceStatements([]), labels: new Map(), ownElementsWithValue: noValues() })
  const latest = filingInventoryTotals(keyenceFacts, 'consolidated', keyenceCheck)[0]
  assert.deepEqual(latest.lines.map((line) => line.sourceConcept), ['jppfs_cor:Inventories'])
  // A column with nothing on the line: no total, the line named as blank (not taken as 0).
  const withoutLatest = keyenceFacts.filter((fact) => !(fact.periodEnd === latest.periodEnd && fact.metric === 'inventories'))
  assert.deepEqual(filingInventoryTotals(withoutLatest, 'consolidated', keyenceCheck)[0],
    { periodEnd: latest.periodEnd, status: 'none', value: null, lines: [], blank: ['Inventories'], reason: null })
  // The whole line beside lines of its breakdown on one balance sheet would count twice: no total.
  const both = checkMoneyFlowStatements({ facts: keyenceFacts, statements: keyenceStatements(['MerchandiseAndFinishedGoods']), labels: new Map(), ownElementsWithValue: noValues() })
  assert.equal(both.scopes.consolidated!.inventories.status, 'whole_and_parts')
  assert.equal(filingInventoryTotals(keyenceFacts, 'consolidated', both)[0].reason, 'whole_and_parts')
  assert.equal(filingInventoryTotals(keyenceFacts, 'consolidated', null)[0].reason, 'not_checked')
}

// 5. Where the income statement shows 持分法 against 営業利益 (owner decision 2026-12-28: the place the amounts give is
// confirmed by the statement's order), and the balance sheet's lines below zero.
{
  const reader = new XbrlFactReader(gunzip('S100YAUO.xbrl.gz'))
  const facts = parseEdinetDetailedFinancialFacts(reader, {
    ticker: '4005', documentId: 'S100YAUO', publishedAt: '2026-06-22T00:00:00', periodEnd: '2026-03-31', documentType: '120',
  })
  const statements = readStatementLines(gunzip('linkbases/S100YAUO.pre.xml.gz'))
  const labels = readCompanyLabels(gunzip('linkbases/S100YAUO.lab.xml.gz'))
  const check = (lines: typeof statements, items = facts) => checkMoneyFlowStatements({
    facts: items, statements: lines, labels, ownElementsWithValue: elementsWithValue(reader.facts), ends: elementEnds(reader.facts),
  }).scopes.consolidated!
  // 4005 (IFRS): 持分法による投資損益 just above 営業利益, in the order of the presentation arcs.
  const order = statements.consolidated!.order!.income!
  const [equityAt, operatingAt] = ['ShareOfProfitLossOfInvestmentsAccountedForUsingEquityMethodIFRS', 'OperatingProfitLossIFRS'].map((name) => order.indexOf(name))
  assert.deepEqual([equityAt, operatingAt - equityAt], [11, 1])
  assert.equal(check(statements).equityMethod, 'above')
  // The tree is the concepts' (a filing names one concept by two locators: the one an arc starts from, the one it
  // ends at) and children go by their order attribute, not by where the arcs stand: a link cut down so from 4005's.
  const loc = (label: string, name: string) => `<link:loc xlink:type="locator" xlink:href="x.xsd#jpigp_cor_${name}" xlink:label="${label}" />`
  const arc = (from: string, to: string, at: number) => `<link:presentationArc xlink:type="arc" xlink:from="${from}" xlink:to="${to}" order="${at}" />`
  const cut = `<link:presentationLink xlink:type="extended" xlink:role="http://x/rol_ConsolidatedStatementOfProfitOrLossIFRS">${[
    loc('Items', 'LineItems'), loc('Operating_2', 'OperatingProfitLossIFRS'), arc('Items', 'Operating_2', 2), loc('Equity_2', 'ShareOfProfitLossIFRS'),
    arc('Items', 'Equity_2', 1), loc('Heading', 'Heading'), loc('Items_2', 'LineItems'), arc('Heading', 'Items_2', 1),
  ].join('')}</link:presentationLink>`
  assert.deepEqual(readStatementLines(cut).consolidated!.order!.income, ['Heading', 'LineItems', 'ShareOfProfitLossIFRS', 'OperatingProfitLossIFRS'])
  // The same lines with the two swapped (as 2160, 4911 and ten more of the 149 show them): below.
  const swapped = [...order]
  ;[swapped[equityAt], swapped[operatingAt]] = [swapped[operatingAt], swapped[equityAt]]
  assert.equal(check({ consolidated: { ...statements.consolidated!, order: { ...statements.consolidated!.order, income: swapped } } }).equityMethod, 'below')
  // No 営業利益 read (as 6501, 7011, 7012 under IFRS): no place.
  assert.equal(check(statements, facts.filter((fact) => fact.metric !== 'filed_operating_income')).equityMethod, null)

  // Lines below zero among the assets, from 6458's balance sheet (S100Y1I3, 2026-03, its values copied): 貸倒引当金 in
  // both sections; 減価償却累計額 sits in 有形固定資産 and is not one. The non-current assets may come first (9511):
  // the element says the section.
  const fact = (localName: string, numericValue: number) => ({
    ...reader.facts[0], localName, numericValue,
    context: { ...reader.facts.find((item) => item.context?.id === 'CurrentYearInstant')!.context!, dimensions: [] },
  })
  const numbers = [fact('CashAndDeposits', 17_425_000_000), fact('AllowanceForDoubtfulAccountsCA', -1_469_000_000), fact('CurrentAssets', 46_313_000_000),
    fact('AccumulatedDepreciationBuildingsAndStructures', -12_685_000_000), fact('AllowanceForDoubtfulAccountsIOAByGroup', -18_000_000),
    fact('NoncurrentAssets', 46_883_000_000), fact('Assets', 93_288_000_000)]
  const balanceSheet = (names: string[]): typeof statements => ({ consolidated: {
    standard: { balance_sheet: new Set(names), income: new Set<string>(), cash_flows: new Set<string>() }, companyBalanceSheet: new Set<string>(), order: { balance_sheet: names },
  } })
  const deductionsOf = (names: string[]) => checkMoneyFlowStatements({
    facts, statements: balanceSheet(names), labels: new Map(), ownElementsWithValue: elementsWithValue(numbers), ends: elementEnds(numbers),
  }).scopes.consolidated!.deductions
  const end = reader.facts.find((item) => item.context?.id === 'CurrentYearInstant')!.context!
  const expected = { [end.period.kind === 'instant' ? end.period.instant : '']: [
    { line: 'AllowanceForDoubtfulAccountsCA', section: 'current' }, { line: 'AllowanceForDoubtfulAccountsIOAByGroup', section: 'non_current' },
  ] }
  const names = numbers.map((item) => item.localName)
  assert.deepEqual(deductionsOf(names), expected)
  const fixedFirst = [...names.slice(3, 6), ...names.slice(0, 3), 'Assets']
  assert.deepEqual(Object.values(deductionsOf(fixedFirst))[0].map((item) => item.section), ['non_current', 'current'])

  // A trade side whose parts the table cannot place is decided by the balance sheet's lines (owner decision
  // 2026-12-28): 7011's 営業債権及びその他の債権 and 契約資産, two lines of its balance sheet (S100YHZG, 2026-03, values copied).
  const tradeNumbers = [fact('TradeAndOtherReceivablesCAIFRS', 1_108_557_000_000), fact('ContractAssetsCAIFRS', 1_019_196_000_000)]
  const tradeFacts = tradeNumbers.map((item) => ({
    metric: (item.localName === 'ContractAssetsCAIFRS' ? 'contract_assets' : 'accounts_receivable') as DetailedFinancialMetric, value: item.numericValue,
    sourceConcept: `jpigp_cor:${item.localName}`, periodEnd: Object.keys(expected)[0], consolidationScope: 'consolidated' as const, derivationMethod: null,
  }))
  const tradeOf = (names: string[], ends = true) => checkMoneyFlowStatements({
    facts: tradeFacts, statements: balanceSheet(names), labels: new Map(), ownElementsWithValue: elementsWithValue(tradeNumbers),
    ...(ends ? { ends: elementEnds(tradeNumbers) } : {}),
  }).scopes.consolidated!.trade.receivables
  assert.deepEqual(tradeOf(['TradeAndOtherReceivablesCAIFRS', 'ContractAssetsCAIFRS', 'Assets']).elements, ['ContractAssetsCAIFRS', 'TradeAndOtherReceivablesCAIFRS'])
  assert.equal(tradeOf(['TradeAndOtherReceivablesCAIFRS', 'ContractAssetsCAIFRS', 'Assets']).status, 'matched')
  // The contract asset in a note only is not added (1720, 1382); without the statement's lines nothing is read.
  assert.deepEqual(tradeOf(['TradeAndOtherReceivablesCAIFRS', 'Assets']).elements, ['TradeAndOtherReceivablesCAIFRS'])
  assert.equal(tradeOf(['TradeAndOtherReceivablesCAIFRS', 'ContractAssetsCAIFRS', 'Assets'], false).status, 'nothing_read')
}

// 6. The job after the ingestion, on the isolated test database (npm run test:money-flow-statement-check): it reads
// the kept files of each stored document, saves one checkpoint per document, and writes no fact.
async function job() {
  if (process.env.STOCKBOARD_RUNTIME_SCOPE !== 'test') throw new Error('run through npm run test:money-flow-statement-check (isolated test database)')
  const { client } = await import('@/lib/db/client')
  const { DETAILED_FINANCIAL_PARSER_VERSION } = await import('@/lib/detailed-financial-foundation')
  const { storeDetailedFinancialDocument } = await import('@/lib/server/detailed-financial-foundation-store')
  const { buildNumericXbrlArchive, writeLinkbaseArchive, writeNumericXbrlArchive } = await import('@/lib/server/edinet-xbrl-archive')
  const { runMoneyFlowStatementCheck } = await import('./check-money-flow-statements')
  const { MONEY_FLOW_STATEMENT_CHECK_TYPE } = await import('@/lib/money-flow-statement-check')

  const reader = new XbrlFactReader(gunzip('S100YD7J.xbrl.gz'))
  const parse = (documentId: string) => parseEdinetDetailedFinancialFacts(reader, {
    ticker: '7741', documentId, publishedAt: '2026-06-17T00:00:00', periodEnd: '2026-03-31', documentType: '130',
  })
  const parsed = parse('S100YD7J')
  // S100MISS: the same filing read as another document, whose linkbases were not kept.
  const copy = parse('S100MISS')
  assert.ok(copy.every((fact) => !parsed.some((other) => other.factId === fact.factId)))
  for (const [documentId, facts] of [['S100YD7J', parsed], ['S100MISS', copy]] as const) {
    await storeDetailedFinancialDocument({ documentId, facts, checkpoint: { status: 'completed', sourceRows: reader.facts.length, persistedRows: facts.length, details: {} } })
  }
  const archiveDir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'statement-check-'))
  for (const documentId of ['S100YD7J', 'S100MISS']) writeNumericXbrlArchive(archiveDir, documentId, buildNumericXbrlArchive(reader, documentId))
  for (const kind of ['pre', 'lab'] as const) {
    writeLinkbaseArchive(archiveDir, 'S100YD7J', kind, Buffer.from(gunzip(`linkbases/S100YD7J.${kind}.xml.gz`), 'utf8'))
  }
  const factRows = async () => Number((await client.execute(`SELECT COUNT(*) AS count FROM detailed_financial_facts`)).rows[0].count)
  const before = await factRows()
  const saved = async (documentId: string) => {
    const row = (await client.execute({
      sql: `SELECT status, details_json FROM financial_foundation_backfill_checkpoints WHERE checkpoint_type = ? AND checkpoint_key = ?`,
      args: [MONEY_FLOW_STATEMENT_CHECK_TYPE, documentId],
    })).rows[0]
    return row ? { status: String(row.status), details: JSON.parse(String(row.details_json)) } : null
  }
  // Where it runs is checked before the database is opened (Codex PRB-r5 5): the kept files' folder (absolute, there,
  // with files in it) and the database file, which it never makes (lib/db/client would make ./data/stockboard.db).
  await assert.rejects(runMoneyFlowStatementCheck({ archiveDir: '' }), /DETAIL_FIN_ARCHIVE_DIR is required/)
  await assert.rejects(runMoneyFlowStatementCheck({ archiveDir: 'kept' }), /must be an absolute path/)
  await assert.rejects(runMoneyFlowStatementCheck({ archiveDir: path.join(archiveDir, 'none') }), /is not a folder/)
  const emptyDir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'statement-check-empty-'))
  await assert.rejects(runMoneyFlowStatementCheck({ archiveDir: emptyDir }), /has no files/)
  const noDatabase = path.join(emptyDir, 'stockboard.db')
  await assert.rejects(runMoneyFlowStatementCheck({ archiveDir, dbPath: noDatabase }), /does not exist/)
  assert.equal(fs.existsSync(noDatabase), false)
  // Nor the work folder's database when none is named, nor Turso without USE_LOCAL_DB=1.
  const env = { ...process.env }
  try {
    delete process.env.STOCKBOARD_DB_PATH
    delete process.env.LOCAL_DB_PATH
    await assert.rejects(runMoneyFlowStatementCheck({ archiveDir }), /STOCKBOARD_DB_PATH is not set/)
    process.env.STOCKBOARD_DB_PATH = env.STOCKBOARD_DB_PATH
    process.env.TURSO_DATABASE_URL = 'libsql://made-up.invalid'
    delete process.env.USE_LOCAL_DB
    await assert.rejects(runMoneyFlowStatementCheck({ archiveDir }), /USE_LOCAL_DB=1 is required/)
  } finally {
    for (const key of ['STOCKBOARD_DB_PATH', 'LOCAL_DB_PATH', 'TURSO_DATABASE_URL', 'USE_LOCAL_DB']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
  }
  fs.rmSync(emptyDir, { recursive: true, force: true })
  assert.equal(await saved('S100YD7J'), null)
  const summaryOf = (counts: Partial<Awaited<ReturnType<typeof runMoneyFlowStatementCheck>>>) => ({
    documents: 2, checked: 0, skipped: 0, missingFiles: 0, noRows: 0, failed: 0, kept: 0, ...counts,
  })
  // The ingestion of a document's rows as its checkpoint gives it (parser version, time, rows).
  const ingestion = async (documentId: string) => {
    const row = (await client.execute({
      sql: `SELECT json_extract(details_json, '$.parserVersion') AS version, updated_at, persisted_rows FROM financial_foundation_backfill_checkpoints
        WHERE checkpoint_type = 'detailed_financial' AND checkpoint_key = ?`,
      args: [documentId],
    })).rows[0]
    return { parserVersion: row.version == null ? null : String(row.version), updatedAt: Number(row.updated_at), rows: Number(row.persisted_rows) }
  }

  // A limit stops the run after that many documents (they are taken in id order: S100MISS first).
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir, limit: 1 }), summaryOf({ missingFiles: 1 }))
  assert.equal(await saved('S100YD7J'), null)
  // The next limited run gets past it: a document whose files were missing comes after the others (Codex PRB-r5 8).
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir, limit: 1 }), summaryOf({ checked: 1 }))
  const checked = await saved('S100YD7J')
  assert.equal(checked?.status, 'completed')
  assert.equal(checked?.details.version, MONEY_FLOW_STATEMENT_CHECK_VERSION)
  assert.equal(checked?.details.parserVersion, DETAILED_FINANCIAL_PARSER_VERSION)
  assert.deepEqual(checked?.details.ingestion, await ingestion('S100YD7J'))
  assert.equal(checked?.details.scopes.consolidated.trade.receivables.status, 'matched')
  assert.equal(tradeCheckAllowsTurnover(checked?.details, 'consolidated', 'payables'), true)
  // Checked once; a document whose files were missing is looked at again, and found once they are kept.
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ skipped: 1, missingFiles: 1 }))
  assert.deepEqual(await saved('S100MISS'), {
    status: 'missing_files',
    details: { version: MONEY_FLOW_STATEMENT_CHECK_VERSION, parserVersion: DETAILED_FINANCIAL_PARSER_VERSION, ingestion: await ingestion('S100MISS'), missing: { pre: 'absent', lab: 'absent', numbers: null } },
  })
  assert.equal(await factRows(), before)
  for (const kind of ['pre', 'lab'] as const) {
    writeLinkbaseArchive(archiveDir, 'S100MISS', kind, Buffer.from(gunzip(`linkbases/S100YD7J.${kind}.xml.gz`), 'utf8'))
  }
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ checked: 1, skipped: 1 }))
  assert.equal((await saved('S100MISS'))?.status, 'completed')
  // Rows stored by another parser version are checked again; so is everything when asked.
  const setParserVersion = (documentId: string, version: string) => client.execute({
    sql: `UPDATE financial_foundation_backfill_checkpoints SET details_json = json_set(details_json, '$.parserVersion', ?) WHERE checkpoint_type = 'detailed_financial' AND checkpoint_key = ?`,
    args: [version, documentId],
  })
  await setParserVersion('S100YD7J', 'edinet-detailed-financial-v4')
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ checked: 1, skipped: 1 }))
  assert.equal((await saved('S100YD7J'))?.details.parserVersion, 'edinet-detailed-financial-v4')
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir, recheck: true }), summaryOf({ checked: 2 }))
  // The same parser version reading the document again replaces its rows (a later time): checked again (Codex PRB-r5 1).
  // The time is moved back a minute, on the ingestion and on the check made after it, as if both were made then.
  const moveBack = async (documentId: string) => {
    await client.execute({ sql: `UPDATE financial_foundation_backfill_checkpoints SET updated_at = updated_at - 60 WHERE checkpoint_type = 'detailed_financial' AND checkpoint_key = ?`, args: [documentId] })
    await client.execute({
      sql: `UPDATE financial_foundation_backfill_checkpoints SET details_json = json_set(details_json, '$.ingestion.updatedAt', json_extract(details_json, '$.ingestion.updatedAt') - 60)
        WHERE checkpoint_type = ? AND checkpoint_key = ?`,
      args: [MONEY_FLOW_STATEMENT_CHECK_TYPE, documentId],
    })
  }
  await setParserVersion('S100YD7J', DETAILED_FINANCIAL_PARSER_VERSION)
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ checked: 1, skipped: 1 }))
  await moveBack('S100YD7J')
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ skipped: 2 }))
  await storeDetailedFinancialDocument({ documentId: 'S100YD7J', facts: parsed, checkpoint: { status: 'completed', sourceRows: reader.facts.length, persistedRows: parsed.length, details: {} } })
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ checked: 1, skipped: 1 }))
  assert.deepEqual((await saved('S100YD7J'))?.details.ingestion, await ingestion('S100YD7J'))

  // Asked to check again with the files missing: a completed check of the same rows is kept (Codex PRB-r5 6).
  const keptBefore = await saved('S100YD7J')
  const otherDir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'statement-check-other-'))
  writeNumericXbrlArchive(otherDir, 'S100MISS', buildNumericXbrlArchive(reader, 'S100MISS'))
  for (const kind of ['pre', 'lab'] as const) writeLinkbaseArchive(otherDir, 'S100MISS', kind, Buffer.from(gunzip(`linkbases/S100YD7J.${kind}.xml.gz`), 'utf8'))
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir: otherDir, recheck: true }), summaryOf({ checked: 1, kept: 1 }))
  assert.deepEqual(await saved('S100YD7J'), keptBefore)
  fs.rmSync(otherDir, { recursive: true, force: true })

  // A document whose kept file cannot be read is recorded as failed, with the error, and the run goes on (Codex
  // PRB-r5 8); it is looked at again in the next run, after the others.
  const unreadable = path.join(archiveDir, 'S100MISS.pre.xml.gz')
  assert.ok(fs.existsSync(unreadable))
  await setParserVersion('S100MISS', 'edinet-detailed-financial-v4')
  await setParserVersion('S100YD7J', 'edinet-detailed-financial-v4')
  fs.chmodSync(unreadable, 0o000)
  try {
    assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ checked: 1, failed: 1 }))
  } finally {
    fs.chmodSync(unreadable, 0o644)
  }
  const failed = (await client.execute({
    sql: `SELECT status, error_message FROM financial_foundation_backfill_checkpoints WHERE checkpoint_type = ? AND checkpoint_key = 'S100MISS'`,
    args: [MONEY_FLOW_STATEMENT_CHECK_TYPE],
  })).rows[0]
  assert.equal(failed.status, 'failed')
  assert.match(String(failed.error_message), /EACCES|permission/i)
  assert.equal((await saved('S100YD7J'))?.status, 'completed')
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ checked: 1, skipped: 1 }))
  assert.equal((await saved('S100MISS'))?.status, 'completed')
  await setParserVersion('S100YD7J', DETAILED_FINANCIAL_PARSER_VERSION)
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ checked: 1, skipped: 1 }))

  // A document read with no rows (no_data, nothing kept) is recorded as such.
  await client.execute(`DELETE FROM detailed_financial_facts WHERE disclosure_id = 'S100MISS'`)
  await client.execute(`UPDATE financial_foundation_backfill_checkpoints SET status = 'no_data', details_json = '{}' WHERE checkpoint_type = 'detailed_financial' AND checkpoint_key = 'S100MISS'`)
  assert.deepEqual(await runMoneyFlowStatementCheck({ archiveDir }), summaryOf({ skipped: 1, noRows: 1 }))
  assert.equal((await saved('S100MISS'))?.status, 'no_rows')
  // Only the checkpoints of the check were written by it.
  const types = (await client.execute(`SELECT checkpoint_type, COUNT(*) AS count FROM financial_foundation_backfill_checkpoints GROUP BY checkpoint_type ORDER BY checkpoint_type`)).rows
  assert.deepEqual(types.map((row) => `${row.checkpoint_type}:${row.count}`), ['detailed_financial:2', `${MONEY_FLOW_STATEMENT_CHECK_TYPE}:2`])
  fs.rmSync(archiveDir, { recursive: true, force: true })

  // 6. The read model (GET /api/money-flow/[ticker]): from the database only, nothing written.
  const { getMoneyFlowReadModel, MONEY_FLOW_QUERIES } = await import('@/lib/server/money-flow-read-model')
  const { saveBackfillCheckpoint } = await import('@/lib/server/detailed-financial-foundation-store')
  // 川崎重工業 (7012): 2022-03 under Japanese GAAP (S100O7VN, filed 2022-06-24), 2023-03 under IFRS with the prior
  // year restated in IFRS (S100R4RQ, filed 2023-06-28). Neither is checked.
  for (const [documentId, publishedAt] of [['S100O7VN', '2022-06-24T00:00:00'], ['S100R4RQ', '2023-06-28T00:00:00']] as const) {
    const facts = parseEdinetDetailedFinancialFacts(new XbrlFactReader(gunzip(`${documentId}.xbrl.gz`)), {
      ticker: '7012', documentId, publishedAt, periodEnd: '', documentType: '120',
    })
    await storeDetailedFinancialDocument({ documentId, facts, checkpoint: { status: 'completed', sourceRows: 0, persistedRows: facts.length, details: {} } })
  }
  // HOYA's original report for 2026-03 (S100ORIG, filed 2026-06-05), corrected by S100YD7J (filed 2026-06-17).
  const original = parseEdinetDetailedFinancialFacts(reader, {
    ticker: '7741', documentId: 'S100ORIG', publishedAt: '2026-06-05T00:00:00', periodEnd: '2026-03-31', documentType: '120',
  })
  await storeDetailedFinancialDocument({ documentId: 'S100ORIG', facts: original, checkpoint: { status: 'completed', sourceRows: 0, persistedRows: original.length, details: {} } })
  // A report with standalone figures only: HOYA's standalone figures of S100YD7J stored alone under 7742.
  const solo = parseEdinetDetailedFinancialFacts(reader, {
    ticker: '7742', documentId: 'S100SOLO', publishedAt: '2026-06-17T00:00:00', periodEnd: '2026-03-31', documentType: '120',
  }).filter((fact) => fact.consolidationScope === 'standalone')
  await storeDetailedFinancialDocument({ documentId: 'S100SOLO', facts: solo, checkpoint: { status: 'completed', sourceRows: 0, persistedRows: solo.length, details: {} } })
  // 三菱UFJ (8306), recorded by the ingestion as a financial company.
  await saveBackfillCheckpoint({ type: 'detailed_financial_periods', key: '8306', status: 'complete', sourceRows: 0, persistedRows: 0, details: { scope: 'financial' } })
  // Companies to compare with, made up for this test (not 会社四季報's list): 7012, one without a code and 9999 (no
  // figures) as 7741's 比較会社; 7731 (no figures) and 7742 beside it in the same 60-way category.
  await client.execute(`INSERT INTO stock_shikiho_rivals (ticker, position, rival_code, rival_name) VALUES
    ('7741', 1, '7012', '川崎重工業'), ('7741', 2, NULL, 'カール・ツァイス'), ('7741', 3, '9999', '数字の無い会社')`)
  await client.execute(`INSERT INTO stock_classification (ticker, major_category, sub_industry) VALUES
    ('7741', '精密機器', 'レンズ'), ('7742', '精密機器', 'レンズ'), ('7731', '精密機器', 'カメラ'), ('7012', '精密機器', '重工'),
    ('9999', '精密機器', 'その他'), ('8306', '銀行', '銀行')`)

  const snapshot = async () => JSON.stringify((await client.execute(`
    SELECT (SELECT COUNT(*) FROM detailed_financial_facts) AS facts,
      (SELECT COUNT(*) FROM financial_foundation_backfill_checkpoints) AS checkpoints,
      (SELECT MAX(updated_at) FROM financial_foundation_backfill_checkpoints) AS updated`)).rows[0])
  const unchanged = await snapshot()

  const hoya = await getMoneyFlowReadModel('7741', null)
  assert.equal(hoya.coverage, 'covered')
  assert.equal(hoya.periods.length, 1)
  const [latest] = hoya.periods
  // The correction is the latest report for 2026-03, and it is checked; days for this year and the one before, both
  // from the corrected report.
  assert.deepEqual([latest.periodEnd, latest.document.id, latest.document.corrected, latest.scope, latest.accountingStandard, latest.check],
    ['2026-03-31', 'S100YD7J', true, 'consolidated', 'IFRS', 'completed'])
  assert.equal(latest.trade.receivables.current?.days, (209_613_000_000 / 947_749_000_000) * 365)
  assert.equal(latest.trade.receivables.prior?.days, (177_145_000_000 / 866_032_000_000) * 365)
  assert.equal(latest.trade.receivables.current?.total.includesOther, true)
  assert.equal(latest.trade.payables.current?.reason, 'no_flow')
  assert.equal(latest.inventories.current?.status, 'complete')
  assert.deepEqual(latest.inventories.current?.lines.map((line) => line.sourceConcept), ['jpigp_cor:InventoriesCAIFRS'])
  // The diagrams' items for the year and the one before, both from the corrected report; the diagrams; the 照合.
  assert.deepEqual([latest.flow.current?.periodEnd, latest.flow.prior?.periodEnd, latest.flow.current?.documentId, latest.flow.prior?.documentId],
    ['2026-03-31', '2025-03-31', 'S100YD7J', 'S100YD7J'])
  assert.equal(latest.flow.current?.items.sales.value, 947_749_000_000)
  assert.equal(latest.flow.current?.items.sales.publishedAt, latest.document.publishedAt)
  assert.deepEqual(Object.values(latest.diagrams ?? {}).map((diagram) => diagram.ok), [true, true, true, true])
  assert.deepEqual(latest.crossChecks.map((check) => check.key), ['retained', 'cash', 'fixed_assets', 'debt', 'working_capital'])
  assert.equal(latest.crossChecks.find((check) => check.key === 'cash')?.difference, 0)
  // 比較会社 in 会社四季報's order (one without a code too), then the rest of the category, each with whether it has figures.
  assert.deepEqual(hoya.candidates, {
    rivals: [
      { ticker: '7012', name: '川崎重工業', hasFigures: true }, { ticker: null, name: 'カール・ツァイス', hasFigures: false },
      { ticker: '9999', name: '数字の無い会社', hasFigures: false },
    ],
    sameCategory: [{ ticker: '7731', name: null, hasFigures: false }, { ticker: '7742', name: null, hasFigures: true }],
  })
  console.log(`money-flow read model: ${JSON.stringify(hoya).length} characters for 7741 (one period)`)
  // Asked as of a date before the correction: the original report, not checked, so no days.
  const asFiled = (await getMoneyFlowReadModel('7741', '2026-06-10')).periods[0]
  assert.deepEqual([asFiled.document.id, asFiled.document.corrected, asFiled.check], ['S100ORIG', false, 'not_checked'])
  assert.equal(asFiled.trade.receivables.current?.days, null)
  assert.equal(asFiled.trade.receivables.current?.reason, 'not_checked')
  assert.equal(asFiled.inventories.current?.reason, 'not_checked')
  // Not checked: no diagram is drawn from it.
  assert.deepEqual([asFiled.flow, asFiled.diagrams, asFiled.crossChecks], [{ current: null, prior: null }, null, []])
  assert.equal((await getMoneyFlowReadModel('7741', '2026-06-01')).coverage, 'no_data')

  // A change of standard is marked; each period's prior figures come from its own report (S100R4RQ's 2022-03 column
  // is in IFRS, not S100O7VN's Japanese GAAP figures).
  const kawasaki = await getMoneyFlowReadModel('7012', null)
  assert.deepEqual(kawasaki.periods.map((period) => [period.periodEnd, period.document.id, period.accountingStandard, period.standardChanged]), [
    ['2023-03-31', 'S100R4RQ', 'IFRS', true], ['2022-03-31', 'S100O7VN', 'JGAAP', false],
  ])
  const restated = kawasaki.periods[0].trade.receivables.prior?.total.whole?.sourceConcept
  const asReported = kawasaki.periods[1].trade.receivables.current?.total.whole?.sourceConcept
  assert.ok(restated?.endsWith('IFRS') && !asReported?.endsWith('IFRS'), `${restated} ${asReported}`)

  const standalone = (await getMoneyFlowReadModel('7742', null)).periods[0]
  assert.deepEqual([standalone.scope, standalone.standaloneOnly, standalone.accountingStandard], ['standalone', true, 'JGAAP'])
  assert.equal(standalone.trade.receivables.current?.total.value, 57_226_000_000)

  const excluded = await getMoneyFlowReadModel('8306', null)
  assert.deepEqual([excluded.coverage, excluded.periods.length], ['excluded', 0])
  assert.match(excluded.reason ?? '', /金融業/)
  assert.deepEqual(excluded.candidates, { rivals: [], sameCategory: [] })
  assert.equal((await getMoneyFlowReadModel('9999', null)).coverage, 'no_data')
  assert.equal(await snapshot(), unchanged)
  // A check made on rows the ingestion has replaced since counts as none (Codex PRB-r5 1): rows of another parser
  // version, or the same version reading the document again (a later time: moved back a minute as above).
  const useCheck = async () => {
    const period = (await getMoneyFlowReadModel('7741', null)).periods[0]
    return [period.check, period.trade.receivables.current?.days != null, period.flow.current != null]
  }
  assert.deepEqual(await useCheck(), ['completed', true, true])
  await setParserVersion('S100YD7J', 'edinet-detailed-financial-v5')
  assert.deepEqual(await useCheck(), ['not_checked', false, false])
  await setParserVersion('S100YD7J', DETAILED_FINANCIAL_PARSER_VERSION)
  assert.deepEqual(await useCheck(), ['completed', true, true])
  await moveBack('S100YD7J')
  assert.deepEqual(await useCheck(), ['completed', true, true])
  await storeDetailedFinancialDocument({ documentId: 'S100YD7J', facts: parsed, checkpoint: { status: 'completed', sourceRows: reader.facts.length, persistedRows: parsed.length, details: {} } })
  assert.deepEqual(await useCheck(), ['not_checked', false, false])
  // Checked again on the rows as they are now, it is used again.
  const recheckDir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'statement-check-again-'))
  writeNumericXbrlArchive(recheckDir, 'S100YD7J', buildNumericXbrlArchive(reader, 'S100YD7J'))
  for (const kind of ['pre', 'lab'] as const) writeLinkbaseArchive(recheckDir, 'S100YD7J', kind, Buffer.from(gunzip(`linkbases/S100YD7J.${kind}.xml.gz`), 'utf8'))
  assert.equal((await runMoneyFlowStatementCheck({ archiveDir: recheckDir })).checked, 1)
  fs.rmSync(recheckDir, { recursive: true, force: true })
  assert.deepEqual(await useCheck(), ['completed', true, true])

  // 4494 files its standalone statements in both standards (S100Y6VZ, its rows and check as in flow-facts-149.json.gz):
  // the answer is the same whatever the order of its rows, with no trade or inventory totals and the standard of the
  // figures read (IFRS) (Codex PRB-r5 7). Before the fix the totals and the standard came from whichever row was first.
  const { moneyFlowPeriod } = await import('@/lib/server/money-flow-read-model')
  type FlowRow = { docID: string; scope: ConsolidationScope; facts: Array<[DetailedFinancialMetric, number, string, string | null, string, string | null]>; check: Record<string, unknown> }
  const twoRow = (JSON.parse(gunzip('flow-facts-149.json.gz')) as Array<FlowRow & { ticker: string }>).find((item) => item.ticker === '4494')!
  const twoFacts = twoRow.facts.map(([metric, value, sourceConcept, periodStart, periodEnd, derivationMethod]) => ({
    metric, value, sourceConcept, periodStart, periodEnd, derivationMethod, publishedAt: '2026-05-28T00:00:00', consolidationScope: twoRow.scope,
    accountingStandard: sourceConcept.endsWith('IFRS') ? 'IFRS' : 'JGAAP', correctionStatus: 'original', documentId: twoRow.docID,
  }))
  const twoIngestion = { parserVersion: DETAILED_FINANCIAL_PARSER_VERSION, updatedAt: 1, rows: twoFacts.length }
  const twoPeriod = (rows: typeof twoFacts) => moneyFlowPeriod(
    { id: twoRow.docID, periodEnd: '2026-02-28', publishedAt: '2026-05-28T00:00:00', corrected: false, facts: rows },
    { status: 'completed', details: { ...twoRow.check, ingestion: twoIngestion } }, twoIngestion,
  )
  const asStored = twoPeriod(twoFacts)
  // Any saved status of another ingestion or check version is not_checked (Codex PRB-r6 5).
  for (const status of ['missing_files', 'failed', 'no_rows', 'completed']) {
    const stale = moneyFlowPeriod({ id: twoRow.docID, periodEnd: '2026-02-28', publishedAt: '2026-05-28T00:00:00', corrected: false, facts: twoFacts },
      { status, details: { ...twoRow.check, ingestion: { ...twoIngestion, rows: -1 } } }, twoIngestion)
    assert.equal(stale.check, 'not_checked', status)
    const otherVersion = moneyFlowPeriod({ id: twoRow.docID, periodEnd: '2026-02-28', publishedAt: '2026-05-28T00:00:00', corrected: false, facts: twoFacts },
      { status, details: { ...twoRow.check, version: -1, ingestion: twoIngestion } }, twoIngestion)
    assert.equal(otherVersion.check, 'not_checked', `${status}, another check version`)
  }
  assert.equal(moneyFlowPeriod({ id: twoRow.docID, periodEnd: '2026-02-28', publishedAt: '2026-05-28T00:00:00', corrected: false, facts: twoFacts },
    { status: 'missing_files', details: { ...twoRow.check, ingestion: twoIngestion } }, twoIngestion).check, 'missing_files', 'a current record keeps its status')
  assert.deepEqual(twoPeriod([...twoFacts].reverse()), asStored)
  assert.deepEqual([asStored.check, asStored.accountingStandard, asStored.flow.current?.standard], ['completed', 'IFRS', 'ifrs'])
  assert.deepEqual([asStored.trade.receivables, asStored.trade.payables, asStored.inventories],
    [{ current: null, prior: null }, { current: null, prior: null }, { current: null, prior: null }])

  // A check of another version counts as none.
  await client.execute({
    sql: `UPDATE financial_foundation_backfill_checkpoints SET details_json = json_set(details_json, '$.version', 'money-flow-statement-check-v0')
      WHERE checkpoint_type = ? AND checkpoint_key = 'S100YD7J'`,
    args: [MONEY_FLOW_STATEMENT_CHECK_TYPE],
  })
  const older = (await getMoneyFlowReadModel('7741', null)).periods[0]
  assert.deepEqual([older.check, older.trade.receivables.current?.days], ['not_checked', null])

  // Read by index (after the last write: libsql leaves an EXPLAIN statement open).
  const plan = async (sql: string, args: Array<string | number>) => (await client.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args })).rows
    .map((step) => String(step.detail)).join(' | ')
  const factsPlan = await plan(MONEY_FLOW_QUERIES.facts, ['7741', ...Array.from({ length: (MONEY_FLOW_QUERIES.facts.match(/\?/g) ?? []).length - 2 }, () => 'inventories'), '9999'])
  assert.match(factsPlan, /SEARCH detailed_financial_facts USING INDEX detailed_financial_facts_ticker_metric_period_idx \(ticker=\? AND metric=\?/, factsPlan)
  for (const [sql, args] of [[MONEY_FLOW_QUERIES.tickerScope, ['7741']], [MONEY_FLOW_QUERIES.checks(2), [MONEY_FLOW_STATEMENT_CHECK_TYPE, 'S100YD7J', 'S100ORIG']],
    [MONEY_FLOW_QUERIES.ingestions(2), ['S100YD7J', 'S100ORIG']]] as const) {
    const detail = await plan(sql, [...args])
    assert.match(detail, /SEARCH (financial_foundation_backfill_checkpoints|document) USING INDEX sqlite_autoindex_financial_foundation_backfill_checkpoints_1 \(checkpoint_type=\? AND checkpoint_key=\?\)/, detail)
  }
  const candidatePlans: Array<[string, Array<string | number>, RegExp]> = [
    [MONEY_FLOW_QUERIES.rivals, ['7741'], /SEARCH stock_shikiho_rivals USING INDEX sqlite_autoindex_stock_shikiho_rivals_1 \(ticker=\?\)/],
    [MONEY_FLOW_QUERIES.category, ['7741'], /SEARCH stock_classification USING INDEX sqlite_autoindex_stock_classification_1 \(ticker=\?\)/],
    [MONEY_FLOW_QUERIES.peers, ['精密機器', '7741'], /SEARCH stock_classification USING INDEX idx_classification_major \(major_category=\?\)/],
    [MONEY_FLOW_QUERIES.withFigures(2), ['7012', '7742'], /SEARCH detailed_financial_facts USING (COVERING )?INDEX detailed_financial_facts_ticker_metric_period_idx \(ticker=\? AND metric=\?\)/],
  ]
  for (const [sql, args, expected] of candidatePlans) {
    const detail = await plan(sql, args)
    assert.match(detail, expected, detail)
    assert.doesNotMatch(detail, /SCAN/, detail)
  }
  // It opens no kept file and fetches nothing.
  const source = fs.readFileSync(path.join(process.cwd(), 'lib/server/money-flow-read-model.ts'), 'utf8')
  assert.doesNotMatch(source, /edinet-xbrl-archive|edinet-api|node:fs|fetch\(/)
}

job().then(() => console.log('money-flow statement check: ok')).catch((error) => {
  console.error(error)
  process.exit(1)
})
