// components/ui/RankingTable.tsx
// 順位つきの表の共通の部品。列の定義（見出し・幅・並べ替えのキー・中身）を渡して使う。
// 並べ替えは画面の側（URL に書いてサーバーで並べる）。この部品は見出しのボタンから onSort を呼ぶだけ。

import type { ReactNode } from 'react'
import { cn } from '@/lib/util/cn'

export interface RankingColumn<Row> {
  key: string
  label: ReactNode
  align?: 'left' | 'right'
  /** <col> の幅（例: 'w-[104px]'）。無い列が残りの幅を分ける */
  width?: string
  /** 広い画面（1360px 以上）だけに出す */
  wideOnly?: boolean
  /** 有れば見出しを並べ替えのボタンにする */
  sortKey?: string
  className?: string | ((row: Row) => string)
  title?: (row: Row) => string | undefined
  cell: (row: Row) => ReactNode
}

interface RankingTableProps<Row> {
  /** 読み上げ用の表の名前 */
  caption: string
  rows: readonly Row[]
  rowKey: (row: Row) => string
  rank: (row: Row) => number
  columns: ReadonlyArray<RankingColumn<Row>>
  /** 表の最小幅（例: 'min-w-[1160px]'）。狭い画面では横に動かす */
  minWidth: string
  onSort?: (key: string) => void
  /** 有ればスマホ（sm 未満）では表の代わりにこのカードを並べる */
  card?: (row: Row) => ReactNode
  rowClassName?: string
}

const WIDE_ONLY = 'hidden min-[1360px]:table-cell'

export function RankingTable<Row>({ caption, rows, rowKey, rank, columns, minWidth, onSort, card, rowClassName }: RankingTableProps<Row>) {
  const alignClass = (column: RankingColumn<Row>) => (column.align === 'right' ? 'text-right' : 'text-left')
  return <>
    <div className={cn('overflow-x-auto', card && 'hidden sm:block')}>
      <table className={cn('w-full table-fixed border-collapse text-[11px]', minWidth)}>
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          <col className="w-[44px]" />
          {columns.map((column) => <col key={column.key} className={cn(column.width, column.wideOnly && 'hidden min-[1360px]:table-column')} />)}
        </colgroup>
        <thead className="sticky top-0 z-10 text-[11px] font-bold">
          <tr className="border-b border-[var(--color-border-default)]">
            <th scope="col" className="whitespace-nowrap px-1.5 py-2 text-right">順位</th>
            {columns.map((column) => (
              <th key={column.key} scope="col" className={cn('whitespace-nowrap px-2 py-2', alignClass(column), column.wideOnly && WIDE_ONLY)}>
                {column.sortKey && onSort ? (
                  <button type="button" onClick={() => onSort(column.sortKey!)} className={cn('w-full whitespace-nowrap font-inherit hover:text-[var(--color-brand-800)]', alignClass(column))}>{column.label}</button>
                ) : column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--color-border-subtle)]">
          {rows.map((row) => (
            <tr key={rowKey(row)} className={cn('hover:bg-[var(--color-surface-subtle)]', rowClassName)}>
              <td className="whitespace-nowrap px-1.5 py-2 text-right font-black tabular-nums text-[var(--color-text-tertiary)]">{rank(row)}</td>
              {columns.map((column) => (
                <td
                  key={column.key}
                  title={column.title?.(row)}
                  className={cn('whitespace-nowrap px-2 py-2', alignClass(column), column.wideOnly && WIDE_ONLY, typeof column.className === 'function' ? column.className(row) : column.className)}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {card && <div className="divide-y divide-[var(--color-border-default)] sm:hidden">{rows.map((row) => <article key={rowKey(row)} className="px-3 py-3">{card(row)}</article>)}</div>}
  </>
}
