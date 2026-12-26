import { buildScreeningServingDate } from '@/lib/server/integrated-screener-serving'
import { execGet } from '@/lib/db/client'

async function main() {
  const requestedArg = process.argv.find((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)) ?? null
  const force = process.argv.includes('--force') || process.env.INTEGRATED_SCREENER_FORCE === '1'
  // INTEGRATED_SCREENER_LATEST=1: the latest snapshot date, rebuilt only when its stored build no longer
  // matches the inputs it was built from (prices, valuation, financial metrics and disclosures, classification,
  // universe, momentum, margin, sector strength and the serving version).
  const latestDate = !requestedArg && !force && process.env.INTEGRATED_SCREENER_LATEST === '1'
    ? (await execGet<{ date: string | null }>('SELECT MAX(date) AS date FROM daily_snapshots'))?.date ?? null
    : null
  const requestedDate = requestedArg ?? latestDate
  const before = await execGet<{ page_count: number; page_size: number }>('SELECT page_count, page_size FROM pragma_page_count(), pragma_page_size()')
  const result = await buildScreeningServingDate(requestedDate, force)
  const after = await execGet<{ page_count: number; page_size: number }>('SELECT page_count, page_size FROM pragma_page_count(), pragma_page_size()')
  const bytesBefore = Number(before?.page_count ?? 0) * Number(before?.page_size ?? 0)
  const bytesAfter = Number(after?.page_count ?? 0) * Number(after?.page_size ?? 0)
  console.log(JSON.stringify({ ...result, dbBytesBefore: bytesBefore, dbBytesAfter: bytesAfter, dbBytesAdded: bytesAfter - bytesBefore }))
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
