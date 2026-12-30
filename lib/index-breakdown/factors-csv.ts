// 日経平均の株価換算係数の CSV（手で置いたもの）を読む。設計書 3-6: 銘柄の数が 200 未満・240 超なら止まる。
// 【未確認】列の名前・文字コード・キャップ調整比率の列があるかは、まだ見ていない（②-5 の D1）。
// 本物の CSV の列が分かったら、FACTOR_CSV_COLUMNS の 1 か所と、試験の偽物だけを直す。
// 係数は「計算に使う係数（キャップ調整済み）」の列とみなす。キャップ調整比率が別の列なら、ここで掛ける形に直す。
import { readFileSync } from 'node:fs'
import { fromJQuantsCode } from '@/lib/jquants'
import { countNumericCells, csvDataLines, decodeCsvBytes, parseCsvNumber } from '@/lib/index-breakdown/official-csv'

/** 【未確認・仮の名前】D1 で本物の列名に直す。 */
export const FACTOR_CSV_COLUMNS = { code: 'コード', factor: '株価換算係数' } as const
export const FACTOR_CSV_COLUMNS_CONFIRMED = false
export const FACTOR_COUNT_MIN = 200
export const FACTOR_COUNT_MAX = 240

/** "7203"・"72030"・"285A" を 4 けたの銘柄コードにする。コードでなければ null。 */
export function normalizeConstituentCode(value: string): string | null {
  const code = fromJQuantsCode(value.trim().toUpperCase())
  return /^[0-9][0-9A-Z]{3}$/.test(code) ? code : null
}

export interface FactorTable {
  factors: Map<string, number> // 銘柄コード → 係数
  noticeSkipped: boolean
}

export function parseFactorsCsv(text: string): FactorTable {
  // 最後の行は、コードらしい列も無く、数の列も 2 つ（コードと係数）に足りないときだけ注意書きとして飛ばす。
  const { header, rows, noticeSkipped } = csvDataLines(text, (cells, names) =>
    /^[0-9A-Z]{4,5}$/i.test(cells[names.indexOf(FACTOR_CSV_COLUMNS.code)] ?? '') || countNumericCells(cells) >= 2)
  const codeIndex = header.indexOf(FACTOR_CSV_COLUMNS.code)
  const factorIndex = header.indexOf(FACTOR_CSV_COLUMNS.factor)
  if (codeIndex < 0 || factorIndex < 0) {
    throw new Error(`係数の CSV に列「${FACTOR_CSV_COLUMNS.code}」「${FACTOR_CSV_COLUMNS.factor}」がありません`
      + `（見出し: ${header.join(',').slice(0, 200)}）。列の名前は未確認です（lib/index-breakdown/factors-csv.ts）`)
  }
  const factors = new Map<string, number>()
  rows.forEach((cells, index) => {
    const line = index + 1
    const code = normalizeConstituentCode(cells[codeIndex] ?? '')
    if (!code) throw new Error(`係数の CSV のデータの ${line} 行目の銘柄コードが読めません（データの行に見えない最後の行だけ飛ばします）`)
    const factor = parseCsvNumber(cells[factorIndex] ?? '')
    if (factor === null || factor <= 0) throw new Error(`係数の CSV のデータの ${line} 行目の係数が正の数ではありません`)
    if (factors.has(code)) throw new Error(`係数の CSV に同じ銘柄が 2 回あります: ${code}`)
    factors.set(code, factor)
  })
  if (factors.size < FACTOR_COUNT_MIN || factors.size > FACTOR_COUNT_MAX) {
    throw new Error(`係数の CSV の銘柄の数が ${factors.size} です（${FACTOR_COUNT_MIN}〜${FACTOR_COUNT_MAX} のときだけ使います）`)
  }
  return { factors, noticeSkipped }
}

export function readFactorsCsvFile(filePath: string): FactorTable {
  return parseFactorsCsv(decodeCsvBytes(readFileSync(filePath)))
}
