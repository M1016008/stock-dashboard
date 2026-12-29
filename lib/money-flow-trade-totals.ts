import type { DetailedFinancialMetric } from '@/lib/detailed-financial-foundation'

/**
 * Trade receivables and trade payables as a whole (お金の流れ PR-B, rule A, owner decision 2026-12-27).
 *
 * The whole is the one line the parser read (accounts_receivable / accounts_payable), plus the parts PR-A keeps
 * as filed that are lines of their own beside that line. A part the whole line already holds is not added again:
 * the same elements also carry the note that splits a line such as 受取手形及び売掛金. When it cannot be told
 * whether a part is held by the whole line or stands beside it (that depends on the company) and the balance sheet's
 * lines do not tell (`statementLines`), or there is no whole line, the total is "partial": no value is given as the
 * whole, and no turnover days.
 *
 * Which parts a whole line holds is known from its element alone. The table below was checked against the
 * balance sheets (presentation linkbase) of the 149 kept filings: no complete total differs from the sum of
 * the balance-sheet lines, and the filings where adding up would go wrong are partial.
 */
export type TradeSide = 'receivables' | 'payables'

export interface TradeLine {
  value: number
  /** The element as stored (jppfs_cor:NotesAndAccountsReceivableTrade); a bare name is taken too. */
  sourceConcept: string
}

export interface TradeTotal {
  side: TradeSide
  status: 'complete' | 'partial' | 'none'
  /** The whole, only when complete. */
  value: number | null
  whole: TradeLine | null
  /** The parts added to the whole line (complete), or the parts there are (partial). */
  parts: Array<TradeLine & { metric: DetailedFinancialMetric }>
  /**
   * Why the total is partial. unread_line: with the balance sheet's lines given, one of the side's lines is not read.
   */
  reason: 'no_whole_line' | 'unknown_whole_line' | 'part_place_unknown' | 'mixed_standards' | 'unread_line' | null
  /**
   * The whole line also holds receivables or payables that are not trade ones: IFRS 営業債権及びその他の債権,
   * 営業債務及びその他の債務 (owner decision 2026-12-27: complete, shown with the mark 「その他を含む」, also when
   * compared with a Japanese GAAP company).
   */
  includesOther: boolean
}

const WHOLE: Record<TradeSide, DetailedFinancialMetric> = { receivables: 'accounts_receivable', payables: 'accounts_payable' }
export const TRADE_PARTS: Record<TradeSide, readonly DetailedFinancialMetric[]> = {
  receivables: ['notes_receivable_trade', 'accounts_receivable_trade', 'contract_assets', 'electronically_recorded_monetary_claims'],
  payables: ['notes_payable_trade', 'accounts_payable_trade', 'accounts_payable_for_construction_contracts', 'electronically_recorded_obligations'],
}

type Coverage = { holds: readonly DetailedFinancialMetric[]; beside: readonly DetailedFinancialMetric[] }
// What an IFRS line holds is the company's to say (営業債権及びその他の債権 may hold contract assets), so no part
// is known to be beside it.
const IFRS_LINE: Coverage = { holds: [], beside: [] }

/**
 * Per whole-line element: the parts it holds, and the parts that are lines of their own beside it. A part in
 * neither may be either. Under 売掛金 alone a contract asset may be a line of its own or sit in another line
 * (S100Z3MP, 1382: in a note only); under the construction line 受取手形・完成工事未収入金等 it may be held
 * (S100YG4M, 1848). What a line ending in 等 holds beyond the names it gives is the company's to say, so only
 * those names are held and nothing is known to be beside it. An IFRS line only meets IFRS parts: a Japanese GAAP part in its context comes from another
 * statement (a filer with standalone IFRS and Japanese GAAP statements, S100Y6VZ, 4494).
 */
const COVERAGE: Record<string, Coverage> = {
  TradeAndOtherReceivablesCAIFRS: IFRS_LINE,
  TradeAndOtherReceivables2CAIFRS: IFRS_LINE,
  TradeReceivables2AssetsIFRS: IFRS_LINE,
  TradeReceivablesCAIFRS: IFRS_LINE,
  TradeReceivables2CAIFRS: IFRS_LINE,
  NotesAndAccountsReceivableTradeAndContractAssets: {
    holds: ['notes_receivable_trade', 'accounts_receivable_trade', 'contract_assets'], beside: ['electronically_recorded_monetary_claims'],
  },
  NotesAndAccountsReceivableTrade: {
    holds: ['notes_receivable_trade', 'accounts_receivable_trade'], beside: ['contract_assets', 'electronically_recorded_monetary_claims'],
  },
  AccountsReceivableTrade: { holds: ['accounts_receivable_trade'], beside: ['notes_receivable_trade', 'electronically_recorded_monetary_claims'] },
  AccountsReceivableTradeAndContractAssets: {
    holds: ['accounts_receivable_trade', 'contract_assets'], beside: ['notes_receivable_trade', 'electronically_recorded_monetary_claims'],
  },
  NotesReceivableAccountsReceivableFromCompletedConstructionContractsAndOtherCNS: { holds: ['notes_receivable_trade'], beside: [] },
  TradeAndOtherPayablesCLIFRS: IFRS_LINE,
  TradeAndOtherPayables2CLIFRS: IFRS_LINE,
  TradePayables3CLIFRS: IFRS_LINE,
  TradePayablesCLIFRS: IFRS_LINE,
  NotesAndAccountsPayableTrade: { holds: ['notes_payable_trade', 'accounts_payable_trade'], beside: ['electronically_recorded_obligations'] },
  NotesAndOperatingAccountsPayableTrade: { holds: ['notes_payable_trade', 'accounts_payable_trade'], beside: ['electronically_recorded_obligations'] },
  AccountsPayableTrade: {
    holds: ['accounts_payable_trade'],
    beside: ['notes_payable_trade', 'electronically_recorded_obligations', 'accounts_payable_for_construction_contracts'],
  },
  NotesPayableAccountsPayableForConstructionContractsAndOtherCNS: {
    holds: ['notes_payable_trade', 'accounts_payable_for_construction_contracts'], beside: [],
  },
  AccountsPayableForConstructionContractsCNS: {
    holds: ['accounts_payable_for_construction_contracts'], beside: ['notes_payable_trade', 'accounts_payable_trade', 'electronically_recorded_obligations'],
  },
}

const localName = (concept: string) => concept.split(':').at(-1) ?? concept
// Lines of a side's look-alikes that are not trade ones: 設備関係 (ElectronicallyRecordedObligationsFacilitiesCL, 3896 and
// 6666) and non-current (TradeAndOtherReceivablesNCAIFRS, 5482).
const NOT_TRADE = /Facilities|NC[AL](IFRS)?$/
// Elements of the EDINET IFRS taxonomy end in IFRS; the Japanese GAAP ones do not.
const isIfrs = (concept: string) => localName(concept).endsWith('IFRS')

/**
 * The whole of one side, from the lines of one filing's statement (one period, one scope): `lines` holds the
 * whole line and the parts by metric, each with the element it was read from.
 *
 * statementLines: the side's lines the balance sheet shows with a value at that period's end (elements; the
 * company's own lines by label). Where the table cannot tell whether a part stands beside the whole line, the
 * statement does, as for inventories (owner decision 2026-12-28): when every one of those lines is read, the whole
 * line among them, the total is their sum. A value of a note only is not added; nor is a part the whole line holds
 * (the whole and its breakdown both shown). Where the table tells, a line of the side the statement shows (when its
 * lines are given) and the parser does not read leaves the total partial too.
 */
export function tradeTotal(side: TradeSide, lines: Partial<Record<DetailedFinancialMetric, TradeLine>>, statementLines?: readonly string[]): TradeTotal {
  const whole = lines[WHOLE[side]] ?? null
  const parts = TRADE_PARTS[side].flatMap((metric) => {
    const line = lines[metric]
    return line ? [{ metric, value: line.value, sourceConcept: line.sourceConcept }] : []
  })
  const includesOther = whole != null && /^TradeAndOther/.test(localName(whole.sourceConcept))
  const partial = (reason: NonNullable<TradeTotal['reason']>): TradeTotal => ({ side, status: 'partial', value: null, whole, parts, reason, includesOther })
  if (!whole) return parts.length > 0 ? partial('no_whole_line') : { side, status: 'none', value: null, whole: null, parts: [], reason: null, includesOther }
  const coverage = COVERAGE[localName(whole.sourceConcept)]
  if (!coverage) return partial('unknown_whole_line')
  if (parts.some((part) => isIfrs(part.sourceConcept) !== isIfrs(whole.sourceConcept))) return partial('mixed_standards')
  if (parts.some((part) => !coverage.holds.includes(part.metric) && !coverage.beside.includes(part.metric))) {
    // The look-alikes are not lines of the side here either (Codex PRB-r6 4).
    const shown = new Set((statementLines ?? []).filter((line) => !NOT_TRADE.test(line)))
    const wholeElement = localName(whole.sourceConcept)
    const beside = parts.filter((part, index) => shown.has(localName(part.sourceConcept)) && localName(part.sourceConcept) !== wholeElement
      && parts.findIndex((other) => other.sourceConcept === part.sourceConcept) === index)
    const read = new Set([wholeElement, ...beside.map((part) => localName(part.sourceConcept))])
    if (!shown.has(wholeElement) || [...shown].some((line) => !read.has(line)) || beside.some((part) => coverage.holds.includes(part.metric))) {
      return partial('part_place_unknown')
    }
    return { side, status: 'complete', value: whole.value + beside.reduce((sum, part) => sum + part.value, 0), whole, parts: beside, reason: null, includesOther }
  }
  const added = parts.filter((part) => coverage.beside.includes(part.metric))
  if (statementLines) {
    const shown = new Set(statementLines.filter((line) => !NOT_TRADE.test(line)))
    const read = new Set([localName(whole.sourceConcept), ...added.map((part) => localName(part.sourceConcept))])
    // That the lines read are the statement's is the check's (TradeCheck): here no other line of the side may be there.
    if ([...shown].some((line) => !read.has(line))) return partial('unread_line')
  }
  return { side, status: 'complete', value: whole.value + added.reduce((sum, part) => sum + part.value, 0), whole, parts: added, reason: null, includesOther }
}

/**
 * Days of the year's flow (sales for receivables, cost of sales for payables) that the whole stands for; none
 * unless the whole is complete and the flow is positive.
 */
export function tradeTurnoverDays(total: TradeTotal, yearFlow: number | null, daysInYear = 365): number | null {
  if (total.status !== 'complete' || total.value == null || !Number.isFinite(total.value) || total.value < 0) return null
  if (yearFlow == null || !Number.isFinite(yearFlow) || yearFlow <= 0) return null
  if (!Number.isFinite(daysInYear) || daysInYear <= 0) return null
  return (total.value / yearFlow) * daysInYear
}
