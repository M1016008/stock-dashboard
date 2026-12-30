// 段 0（設計書 9-1）: 日経平均を「J-Quants の調整前の終値 × 係数 ÷ つながりの除数」で直近 N 営業日ぶん計算し、
// 公式の終値と比べる確かめの CLI。表なし・定期処理なし・配置なし。
// - DB は開かない（lib/db/ を import しない。scripts/test-index-breakdown-stage0.ts が import をたどって確かめる）。
// - 呼ぶ先は J-Quants だけ（lib/jquants.ts）。日経のサイトには取りに行かない。CSV は手で置いたものを読む。
// - J-Quants のキーは lib/jquants.ts が環境変数から読む。この CLI はキーを出さない・書かない（エラーの文からも消す）。
// - 書くのは --out の JSON だけ。すでにあるファイルは上書きしない。CSV の中身そのもの・係数の値は出力に入れない。
// - 隔離した実行環境（run-isolated-runtime.ts）はキーを消すので、本物の 1 回は運用の会話が塊で、隔離の外で流す（②-4b = A）。
//   日次の時間帯（平日 16:30〜17:40・21:00〜21:55）と、配置・週次・塊の時間は外す。
// - 【未確認】終値の CSV の最後の注意書きの行の文。係数の CSV の列は 12/30 に確かめた（factors-csv.ts）。
// - 係数の CSV の対象日付が、窓の最後の取引日と同じときだけ計算する（それより前の分割は「後の係数 × AdjFactor」で仮に直す）。
//   構成銘柄は窓の中で変わらないとみなす。定期見直しの日（4 月・10 月の最初の取引日、設計書 4-2）をまたぐ窓は断る。
//   臨時の入れ替えは見つけられず、公式との差が大きく出ることでしか分からない。
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fetchJQuantsDailyBarsRawByDate, fromJQuantsCode, type JBarRow } from '@/lib/jquants'
import { getJpTradingDates, getNextJpTradingDate } from '@/lib/server/jp-market-calendar'
import { computeBreakdown, type ConstituentBar } from '@/lib/index-breakdown/compute'
import { FACTOR_CSV_COLUMNS, FACTOR_CSV_COLUMNS_CONFIRMED, readFactorsCsvFile } from '@/lib/index-breakdown/factors-csv'
import { readOfficialCsvFile } from '@/lib/index-breakdown/official-csv'

export const USAGE = 'Usage: npm run -s check:index-breakdown -- --factors <係数の CSV> --official <終値の CSV>'
  + ' --out <新しい JSON> [--days 20] [--to YYYY-MM-DD]'
const OPTION_NAMES = ['--factors', '--official', '--out', '--days', '--to']
const MAX_DAYS = 60
const MAX_EMPTY_DATES = 5 // カレンダーでは取引日でも J-Quants に行が無い日（まだ・データの抜け）を、いくつまで聞くか

export interface CheckOptions { factors: string; official: string; out: string; days: number; to: string; today: string }
export type FetchRows = (date: string) => Promise<Pick<JBarRow, 'Code' | 'C' | 'AdjFactor'>[]>

export function parseCheckArgs(argv: string[], today: string): CheckOptions {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index += 2) {
    const [name, value] = [argv[index], argv[index + 1]]
    if (!OPTION_NAMES.includes(name) || value === undefined || values.has(name)) throw new Error(USAGE)
    values.set(name, value)
  }
  const [factors, official, out] = [values.get('--factors'), values.get('--official'), values.get('--out')]
  const days = Number(values.get('--days') ?? '20')
  const to = values.get('--to') ?? today
  if (!factors || !official || !out || !Number.isInteger(days) || days < 1 || days > MAX_DAYS
    || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new Error(USAGE)
  return { factors, official, out, days, to, today }
}

function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

/** 定期見直しの日のうち、first より後で last までに入る最初の日（無ければ null）。first がその日なら使える。 */
export function crossedReviewDate(first: string, last: string): string | null {
  for (let year = Number(first.slice(0, 4)); year <= Number(last.slice(0, 4)); year += 1) {
    for (const review of [getNextJpTradingDate(`${year}-03-31`), getNextJpTradingDate(`${year}-09-30`)]) {
      if (review && review > first && review <= last) return review
    }
  }
  return null
}

// 係数の CSV は今の期間のもの（日経から今とった物）とみなすので、窓の最初の日から今日までに見直しの日があれば断る。
function refuseReviewCrossing(first: string, last: string, today: string): void {
  const review = crossedReviewDate(first, last > today ? last : today)
  if (review) {
    throw new Error(`窓（${first}〜${last}）と今日（${today}）の間に定期見直しの日 ${review} があります。係数の CSV は今の構成銘柄だけなので、`
      + `--to か --days を変えて、窓の最初の日を ${review} 以後にしてください`)
  }
}

const sha256 = (filePath: string) => createHash('sha256').update(readFileSync(filePath)).digest('hex')
const round2 = (value: number | null) => (value === null ? null : Math.round(value * 100) / 100)

export async function runCheck(options: CheckOptions, fetchRows: FetchRows, log: (line: string) => void): Promise<void> {
  if (existsSync(options.out)) throw new Error(`--out のファイルがすでにあります。上書きしません: ${options.out}`)
  const factorTable = readFactorsCsvFile(options.factors)
  const official = readOfficialCsvFile(options.official)

  // 本当の取引日は J-Quants に行がある日（設計書 3-7）。カレンダーは、どの日を聞くかの目安だけ。
  const candidates = getJpTradingDates(shiftDate(options.to, -(options.days * 2 + 20)), options.to).reverse()
  refuseReviewCrossing(candidates[Math.min(options.days, candidates.length) - 1], options.to, options.today) // J-Quants を呼ぶ前の目安
  const dates: string[] = []
  const notYetDates: string[] = [] // 新しい側の端で、まだ行が無い日
  const jquantsMissingDates: string[] = [] // 間の日で、J-Quants の行が無い日（データの抜け、設計書 3-7）
  const previousDayMissing = new Set<string>() // 抜けの次の日。古い日と比べて計算しない
  const bars = new Map<string, Map<string, ConstituentBar>>()
  for (const date of candidates) {
    if (dates.length > options.days || notYetDates.length + jquantsMissingDates.length >= MAX_EMPTY_DATES) break
    const rows = await fetchRows(date)
    if (rows.length === 0) { // カレンダーでは取引日なのに行が無い
      if (dates.length === 0) notYetDates.push(date)
      else { jquantsMissingDates.push(date); previousDayMissing.add(dates[0]) }
      continue
    }
    const dayBars = new Map<string, ConstituentBar>()
    for (const row of rows) {
      const ticker = fromJQuantsCode(row.Code)
      if (factorTable.factors.has(ticker)) dayBars.set(ticker, { close: row.C, adjFactor: row.AdjFactor })
    }
    dates.unshift(date)
    bars.set(date, dayBars)
  }
  if (dates.length < 2) throw new Error('J-Quants に行がある日が 2 日に足りません')
  if (factorTable.asOf !== dates[dates.length - 1]) {
    throw new Error(`係数の CSV の対象日付 ${factorTable.asOf} が、窓の最後の取引日 ${dates[dates.length - 1]} と違います。--to を対象日付にするか、その日の CSV を置いてください`)
  }
  refuseReviewCrossing(dates[1], dates[dates.length - 1], options.today)
  for (let index = 1; index < dates.length; index += 1) { // 終値の CSV にあるのに、カレンダーが休みとして聞かなかった日も抜け
    const gaps = [...official.closes.keys()].filter((date) => date > dates[index - 1] && date < dates[index])
    if (gaps.length > 0) { jquantsMissingDates.push(...gaps); previousDayMissing.add(dates[index]) }
  }

  const days = computeBreakdown({
    dates, bars, factors: factorTable.factors, anchorIndex: dates.length - 1, officialCloses: official.closes, previousDayMissing,
  })
  const report = {
    kind: 'nk225-breakdown-stage0-check',
    generatedAt: new Date().toISOString(),
    formula: 'D(t) = sum(F(t) * B(t)) / O(t-1); value = sum(F * P) / D; P = J-Quants unadjusted C',
    inputs: {
      factors: {
        file: path.basename(options.factors), sha256: sha256(options.factors), count: factorTable.factors.size,
        noticeSkipped: factorTable.noticeSkipped, columns: FACTOR_CSV_COLUMNS, columnsConfirmed: FACTOR_CSV_COLUMNS_CONFIRMED,
      },
      official: {
        file: path.basename(options.official), sha256: sha256(options.official), days: official.closes.size,
        noticeSkipped: official.noticeSkipped, noticeTextConfirmed: false,
      },
    },
    constituentsAssumedConstant: true,
    factorsAsOf: factorTable.asOf,
    constituentsNote: 'The factor CSV membership is used for every day. Windows crossing a regular review (first trading day'
      + ' of April or October) are refused; irregular changes show up only as a large diff.',
    requestedDays: options.days,
    tradingDates: dates,
    notYetDates: notYetDates.sort(),
    jquantsMissingDates: [...new Set(jquantsMissingDates)].sort(),
    days: days.map((day) => ({
      date: day.date,
      status: day.status,
      computed: round2(day.computed),
      officialClose: day.officialClose,
      diff: round2(day.diff),
      previousOfficialClose: day.previousOfficialClose,
      contributionSum: round2(day.contributionSum),
      missingPriceCount: day.missingPrice.length,
      missingPrice: day.missingPrice,
      noBaseCount: day.noBase.length,
      noBase: day.noBase,
      provisionalFactor: day.provisionalFactor,
    })),
  }
  writeFileSync(options.out, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' })

  log('date        computed    official    diff     contribSum  missing  provisional')
  for (const day of report.days) {
    log([day.date, day.computed ?? day.status, day.officialClose ?? '-', day.diff ?? '-', day.contributionSum ?? '-',
      day.missingPriceCount + day.noBaseCount, day.provisionalFactor.join(' ') || '-'].join('  '))
  }
  if (dates.length <= options.days) log(`取引日が ${dates.length - 1} 日だけでした（頼んだのは ${options.days} 日）`)
  log(`書いた: ${options.out}`)
}

/** J-Quants のキーの値を文から消す（エラーの文に混ざっても出さない）。 */
export function redactSecrets(text: string, environment: NodeJS.ProcessEnv = process.env): string {
  const key = environment.JQUANTS_API_KEY
  return key ? text.split(key).join('[redacted]') : text
}

export async function main(
  argv: string[],
  fetchRows: FetchRows = fetchJQuantsDailyBarsRawByDate,
  log: (line: string) => void = console.log,
  error: (line: string) => void = console.error,
  today: string = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10), // 日本の日付
): Promise<number> {
  try {
    await runCheck(parseCheckArgs(argv, today), fetchRows, (line) => log(redactSecrets(line)))
    return 0
  } catch (caught) {
    error(redactSecrets(caught instanceof Error ? caught.message : String(caught)))
    return 1
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
