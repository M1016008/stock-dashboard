// 日経平均の株価換算係数の CSV（手で置いたもの）を読む。設計書 3-6: 銘柄の数が 200 未満・240 超なら止まる。
// 列は 12/30 に本物で確かめた（D1、d1-findings-20261230.md）: 対象日付,コード,銘柄名,株価換算係数,業種,セクター（cp932）。
// 係数の列は、キャップ調整比率のある銘柄では「キャップ調整済み株価換算係数」（CSV の最後の注意書き）なので、そのまま使う。
// 対象日付は全行で 1 つの日（その日の計算に使う係数）。日付が違う行があれば止まる。
import { readFileSync } from 'node:fs'
import { fromJQuantsCode } from '@/lib/jquants'
import { countNumericCells, csvDataLines, decodeCsvBytes, normalizeCsvDate, parseCsvNumber } from '@/lib/index-breakdown/official-csv'

export const FACTOR_CSV_COLUMNS = { date: '対象日付', code: 'コード', factor: '株価換算係数' } as const
export const FACTOR_CSV_NAME_COLUMN = '銘柄名' // 無くても止めない（PR A の期間の source_name）
export const FACTOR_CSV_COLUMNS_CONFIRMED = true // 12/30 の本物の CSV で確かめた
export const FACTOR_COUNT_MIN = 200
export const FACTOR_COUNT_MAX = 240

/** "7203"・"72030"・"285A" を 4 けたの銘柄コードにする。コードでなければ null。 */
export function normalizeConstituentCode(value: string): string | null {
  const code = fromJQuantsCode(value.trim().toUpperCase())
  return /^[0-9][0-9A-Z]{3}$/.test(code) ? code : null
}

export interface FactorTable {
  factors: Map<string, number> // 銘柄コード → 係数
  names: Map<string, string> // 銘柄コード → 出どころでの銘柄名
  asOf: string // 対象日付（YYYY-MM-DD）
  noticeSkipped: boolean
}

export function parseFactorsCsv(text: string): FactorTable {
  // 最後の行は、対象日付もコードらしい列も無く、数の列も 2 つに足りないときだけ注意書きとして飛ばす（日付だけ残った行は止める、Codex）。
  const { header, rows, noticeSkipped } = csvDataLines(text, (cells, names) => normalizeCsvDate(cells[names.indexOf(FACTOR_CSV_COLUMNS.date)] ?? '') !== null
    || /^[0-9A-Z]{4,5}$/i.test(cells[names.indexOf(FACTOR_CSV_COLUMNS.code)] ?? '') || countNumericCells(cells) >= 2)
  const codeIndex = header.indexOf(FACTOR_CSV_COLUMNS.code)
  const factorIndex = header.indexOf(FACTOR_CSV_COLUMNS.factor)
  const dateIndex = header.indexOf(FACTOR_CSV_COLUMNS.date)
  if (codeIndex < 0 || factorIndex < 0 || dateIndex < 0) {
    throw new Error(`係数の CSV に列「${FACTOR_CSV_COLUMNS.date}」「${FACTOR_CSV_COLUMNS.code}」「${FACTOR_CSV_COLUMNS.factor}」がありません`
      + `（見出し: ${header.join(',').slice(0, 200)}）。日経が列を変えた見込み（lib/index-breakdown/factors-csv.ts）`)
  }
  const factors = new Map<string, number>()
  const names = new Map<string, string>()
  const nameIndex = header.indexOf(FACTOR_CSV_NAME_COLUMN)
  const dates = new Set<string>()
  rows.forEach((cells, index) => {
    const line = index + 1
    const code = normalizeConstituentCode(cells[codeIndex] ?? '')
    if (!code) throw new Error(`係数の CSV のデータの ${line} 行目の銘柄コードが読めません（データの行に見えない最後の行だけ飛ばします）`)
    const factor = parseCsvNumber(cells[factorIndex] ?? '')
    if (factor === null || factor <= 0) throw new Error(`係数の CSV のデータの ${line} 行目の係数が正の数ではありません`)
    if (factors.has(code)) throw new Error(`係数の CSV に同じ銘柄が 2 回あります: ${code}`)
    const date = normalizeCsvDate(cells[dateIndex] ?? '')
    if (!date) throw new Error(`係数の CSV のデータの ${line} 行目の対象日付が読めません`)
    dates.add(date)
    factors.set(code, factor)
    if (nameIndex >= 0 && cells[nameIndex]) names.set(code, cells[nameIndex])
  })
  if (factors.size < FACTOR_COUNT_MIN || factors.size > FACTOR_COUNT_MAX) {
    throw new Error(`係数の CSV の銘柄の数が ${factors.size} です（${FACTOR_COUNT_MIN}〜${FACTOR_COUNT_MAX} のときだけ使います）`)
  }
  if (dates.size !== 1) throw new Error(`係数の CSV の対象日付が 1 つではありません: ${[...dates].sort().join(', ')}`)
  return { factors, names, asOf: [...dates][0], noticeSkipped }
}

export function readFactorsCsvFile(filePath: string): FactorTable {
  return parseFactorsCsv(decodeCsvBytes(readFileSync(filePath)))
}
