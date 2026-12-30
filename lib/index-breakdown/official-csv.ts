// 日経平均の公式の終値の CSV（手で置いたもの）を読む。段 0（scripts/check-index-breakdown.ts）と、後の PR A で使う。
// 形は設計書 2-3・3-6（plan-20261230/nikkei-breakdown）: Shift_JIS、列は「データ日付, 終値, 始値, 高値, 安値」、
// 最後の行は著作権の注意書き。注意書きの文は、本物の CSV が手で置かれるまで未確認なので、
// 「日付で始まらない最後の行」を飛ばす形にしている。DB は開かない。
import { readFileSync } from 'node:fs'

export const OFFICIAL_CSV_HEADER = ['データ日付', '終値', '始値', '高値', '安値'] as const

/** UTF-8（BOM 付きを含む）として正しければ UTF-8、そうでなければ Shift_JIS で読む。どちらでもなければ止まる。 */
export function decodeCsvBytes(bytes: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    text = new TextDecoder('shift_jis', { fatal: true }).decode(bytes)
  }
  return text.replace(/^﻿/, '')
}

/** CSV の 1 行を列に分ける（"..." で囲んだ列と、その中の "" を扱う）。前後の空白は落とす。 */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') { cell += '"'; index += 1 }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') { cells.push(cell.trim()); cell = '' }
    else cell += char
  }
  cells.push(cell.trim())
  return cells
}

/** 空の行を除いた行。最後の行が `isData` に合わなければ注意書きとして外す（途中の行は外さない）。 */
export function csvDataLines(text: string, isData: (cells: string[], header: string[]) => boolean):
  { header: string[]; rows: string[][]; noticeSkipped: boolean } {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  if (lines.length === 0) throw new Error('CSV が空です')
  const header = splitCsvLine(lines[0])
  const rows = lines.slice(1).map(splitCsvLine)
  const noticeSkipped = rows.length > 0 && !isData(rows[rows.length - 1], header)
  if (noticeSkipped) rows.pop()
  return { header, rows, noticeSkipped }
}

/** "2023/01/04" や "2023-1-4" を "2023-01-04" にする。日付でなければ null。 */
export function normalizeCsvDate(value: string): string | null {
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(value)
  if (!match) return null
  const date = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null
}

export function parseCsvNumber(value: string): number | null {
  const number = Number(value.replace(/,/g, ''))
  return value !== '' && Number.isFinite(number) ? number : null
}

export interface OfficialCloses {
  closes: Map<string, number> // 日付（YYYY-MM-DD）→ 終値
  noticeSkipped: boolean
}

export function parseOfficialCsv(text: string): OfficialCloses {
  const { header, rows, noticeSkipped } = csvDataLines(text, (cells) => normalizeCsvDate(cells[0] ?? '') !== null)
  if (header.join(',') !== OFFICIAL_CSV_HEADER.join(',')) {
    throw new Error(`終値の CSV の見出しが想定と違います（想定: ${OFFICIAL_CSV_HEADER.join(',')}）。何も読みません`)
  }
  const closes = new Map<string, number>()
  rows.forEach((cells, index) => {
    const line = index + 1
    const date = normalizeCsvDate(cells[0] ?? '')
    if (!date) throw new Error(`終値の CSV のデータの ${line} 行目が日付で始まりません（最後の行だけ飛ばします）`)
    const close = parseCsvNumber(cells[1] ?? '')
    if (close === null || close <= 0) throw new Error(`終値の CSV のデータの ${line} 行目の終値が数ではありません`)
    if (closes.has(date)) throw new Error(`終値の CSV に同じ日付が 2 回あります: ${date}`)
    closes.set(date, close)
  })
  if (closes.size === 0) throw new Error('終値の CSV に日付の行がありません')
  return { closes, noticeSkipped }
}

export function readOfficialCsvFile(filePath: string): OfficialCloses {
  return parseOfficialCsv(decodeCsvBytes(readFileSync(filePath)))
}
