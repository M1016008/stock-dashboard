// The two fixes to the #196 import code (owner, 12/31). Runs in the isolated test runtime (never the production DB):
//   tsx scripts/run-isolated-runtime.ts test -- tsx scripts/test-financial-import-fixes.ts
import './lib/require-isolated-test-db'
import assert from 'node:assert/strict'
import { execAll } from '@/lib/db/client'
import type { CalculatedFinancialMetric } from '@/lib/financial-metrics'
import { storeAdvancedFinancialMetrics } from '@/lib/server/detailed-financial-metrics'
import { isAnnualSecuritiesReport, type EdinetDocumentIndexRow } from '@/lib/server/edinet-api'

// 1. Rows shaped like the EDINET API spec v2 (3-1 書類一覧API, the withdrawal sample on pp. 60-61).
const filing: EdinetDocumentIndexRow = {
  docID: 'S1000001', secCode: '99990', docTypeCode: '120', withdrawalStatus: '0', xbrlFlag: '1',
}
assert.equal(isAnnualSecuritiesReport(filing), true)
// A withdrawal notice: its parentDocID names the withdrawn filing, its codes are empty.
assert.equal(isAnnualSecuritiesReport({ docID: 'S1000003', parentDocID: 'S1000001', withdrawalStatus: '1' }), false)
assert.equal(isAnnualSecuritiesReport({ ...filing, docID: 'S1000003', withdrawalStatus: '1' }), false)
// A correction (130) of a withdrawn filing is still read: only the status of the row itself counts.
assert.equal(isAnnualSecuritiesReport({ ...filing, docID: 'S1000002', docTypeCode: '130', parentDocID: 'S1000001' }), true)
// A withdrawn filing after the spec's daily update (codes emptied, flags '0').
assert.equal(isAnnualSecuritiesReport({ docID: 'S1000001', withdrawalStatus: '2', docTypeCode: null, xbrlFlag: '0' }), false)
// A withdrawn filing that still carries its codes: refused by the status itself (before the fix it passed).
assert.equal(isAnnualSecuritiesReport({ ...filing, withdrawalStatus: '2' }), false)
assert.equal(isAnnualSecuritiesReport({ ...filing, docTypeCode: '130', withdrawalStatus: '2' }), false)

// 2. The old values of an as-of date stay when writing the new ones fails part-way.
function metric(name: CalculatedFinancialMetric['metric'], value: number): CalculatedFinancialMetric {
  return {
    valueId: `test:${name}`, ticker: '9999', asOf: '2026-12-30', periodStart: '2025-04-01', periodEnd: '2026-03-31',
    metric: name, value, unit: 'JPY', consolidationScope: 'consolidated', accountingStandard: 'JGAAP',
    definitionVersion: 'test', derivationMethod: 'test', inputFactIds: [], source: 'calculated',
  }
}
const stored = async () => (await execAll<{ metric: string; value: number }>(
  "SELECT metric, value FROM calculated_financial_metrics WHERE ticker = '9999' ORDER BY metric",
)).map((row) => `${row.metric}=${Number(row.value)}`)

async function main() {
  const base = { ticker: '9999', asOf: '2026-12-30', isFinancialSector: false }
  await storeAdvancedFinancialMetrics({ ...base, metrics: [metric('ebitda', 100), metric('net_debt', 50)] })
  assert.deepEqual(await stored(), ['ebitda=100', 'net_debt=50'])

  // The second row breaks a NOT NULL column after the delete and the first new row have run.
  const broken = { ...metric('roic', 0.1), unit: null as unknown as string }
  await assert.rejects(storeAdvancedFinancialMetrics({ ...base, metrics: [metric('ebitda', 200), broken] }))
  assert.deepEqual(await stored(), ['ebitda=100', 'net_debt=50'], 'a failed write must leave the old values')

  // A good write replaces the advanced metrics of that as-of date, as before.
  await storeAdvancedFinancialMetrics({ ...base, metrics: [metric('ebitda', 300)] })
  assert.deepEqual(await stored(), ['ebitda=300'])
  console.log('financial import fixes: PASS (withdrawal status 0/1/2, failed metric write keeps the old values)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
