// components/ui/DataTable.tsx
// 一覧の表の共通の部品（design-rules の「表」、見本の案D）。列の定義（見出し・幅・並べ替えのキー・中身）を渡して使う。
// 並べ替えは画面の側。この部品は見出しのボタンから onSort を呼び、sort を渡されたら今の列に ▼▲ を付けるだけ。
// 見出しを止めるには maxHeight（その高さの箱の中で縦にも横にも動かす）、銘柄の列を止めるには stickyFirst。
// 行の下に 1 行を開く（例: 統合スクリーナーの「理由」）には expandedRow。開いた行は色を変え、1 行おきの色は開いた行を数えない。
// 開いた行の中身は、表の幅ではなく箱の見えている幅（横に動かしても左に止める）。

import { Fragment, type CSSProperties, type ReactNode } from 'react'
import { cn } from '@/lib/util/cn'

export interface DataColumn<Row> {
  key: string
  label: ReactNode
  align?: 'left' | 'right'
  /** <col> の幅（例: 'w-[104px]'）。すべての列に幅が有れば、表はその合計まで広がる（狭い画面では横に動かす） */
  width?: string
  /** 広い画面（1360px 以上）だけに出す（group とは一緒に使わない） */
  wideOnly?: boolean
  /** 見出しの上の「まとまり」の行の名前。隣り合う同じ名前の列を 1 つにまとめる */
  group?: string
  /** 有れば見出しを並べ替えのボタンにする */
  sortKey?: string
  /** 1 つの見出しで 2 つ以上の並べ替え（例: コード・銘柄名）。sortKey の代わりに使い、名前ごとのボタンを「・」でつなぐ */
  sortKeys?: ReadonlyArray<{ key: string; label: string }>
  className?: string | ((row: Row) => string)
  title?: (row: Row) => string | undefined
  cell: (row: Row) => ReactNode
}

export interface DataTableSort {
  key: string
  dir: 'asc' | 'desc'
}

interface DataTableProps<Row> {
  /** 読み上げ用の表の名前 */
  caption: string
  rows: readonly Row[]
  rowKey: (row: Row) => string
  /** 有れば先頭に順位の列を付ける */
  rank?: (row: Row) => number
  columns: ReadonlyArray<DataColumn<Row>>
  /** 表の最小幅（例: 'min-w-[1160px]'）。すべての列に幅が有る表では要らない */
  minWidth?: string
  onSort?: (key: string) => void
  /** 今の並べ替え。有れば今の列の見出しに ▼（多い順）▲（少ない順）と aria-sort を付ける */
  sort?: DataTableSort | null
  /** 見出しを止める箱の高さ（例: 'max-h-[72vh]'） */
  maxHeight?: string
  /** 先頭の列（銘柄）を左に止める。順位の列（rank）とは一緒に使わない */
  stickyFirst?: boolean
  /** compact: 行 30px・本文 12.5px・見出し 11.5px 太字・1 行おきに色（見本の案D） */
  density?: 'normal' | 'compact'
  /** 有ればスマホ（sm 未満）では表の代わりにこのカードを並べる */
  card?: (row: Row) => ReactNode
  rowClassName?: string | ((row: Row) => string)
  /** 有れば、null 以外を返した行の下に、全部の列をまたぐ 1 行を開く */
  expandedRow?: (row: Row) => ReactNode | null
  /** 開いた 1 行の <tr> の class（例: スマホでは隠す） */
  expandedRowClassName?: string
}

const WIDE_ONLY = 'hidden min-[1360px]:table-cell'
const GROUP_ROW_HEIGHT = 'h-[22px]'
const BELOW_GROUP_ROW = 'top-[22px]'
// globals.css の `main table`・`main th` は Tailwind の class より強い（@layer の外）ので、案D の罫線の形・字の大きさ・見出しの色は style で付ける。
// まとまりの行の背景は `main th` のまま（surface-subtle）
const COMPACT_TABLE: CSSProperties = { borderCollapse: 'separate', borderSpacing: 0, fontSize: '12.5px' }
const COMPACT_HEAD: CSSProperties = { background: 'var(--color-surface-muted)' }
const COMPACT_GROUP: CSSProperties = { fontSize: '11px', fontWeight: 400 }

/** 隣り合う同じ group の列をまとめる。どの列にも group が無ければ null */
export function columnGroups<Row>(columns: ReadonlyArray<DataColumn<Row>>): Array<{ key: string; label: string; span: number }> | null {
  if (!columns.some((column) => column.group)) return null
  const groups: Array<{ key: string; label: string; span: number }> = []
  for (const column of columns) {
    const label = column.group ?? ''
    const last = groups.at(-1)
    if (last && last.label === label) last.span += 1
    else groups.push({ key: column.key, label, span: 1 })
  }
  return groups
}

export function DataTable<Row>({
  caption, rows, rowKey, rank, columns, minWidth, onSort, sort, maxHeight, stickyFirst = false, density = 'normal', card, rowClassName,
  expandedRow, expandedRowClassName,
}: DataTableProps<Row>) {
  const compact = density === 'compact'
  const stickyHead = Boolean(maxHeight)
  const groups = columnGroups(columns)
  const alignClass = (column: DataColumn<Row>) => (column.align === 'right' ? 'text-right' : 'text-left')
  const pinned = (index: number) => stickyFirst && index === 0
  // 見本の案D の罫線: 下は濃く、右は薄く。止めた銘柄の列の右は濃く
  const gridLines = (pin: boolean) => compact && cn('border-b border-r border-b-[var(--color-border-subtle)]', pin ? 'border-r-[var(--color-border-default)]' : 'border-r-[var(--color-surface-muted)]')
  // 見出しを止める位置（背景は `main th` が塗るので、下の行は透けない）
  const headCell = (pin: boolean, top: string) => stickyHead && cn('sticky', top, pin ? 'left-0 z-30' : 'z-20')
  const headTop = groups ? BELOW_GROUP_ROW : 'top-0'

  return <>
    {/* 開く行を使う表では、箱を @container にする（開いた行の中身の幅 100cqw ＝ 箱の見えている幅） */}
    <div className={cn(stickyHead ? cn('overflow-auto', maxHeight) : 'overflow-x-auto', expandedRow && '@container', card && 'hidden sm:block')}>
      <table className={cn('w-full table-fixed', !compact && 'border-collapse text-[11px]', minWidth)} style={compact ? COMPACT_TABLE : undefined}>
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          {rank && <col className="w-[44px]" />}
          {columns.map((column) => <col key={column.key} className={cn(column.width, column.wideOnly && 'hidden min-[1360px]:table-column')} />)}
        </colgroup>
        <thead className={cn(!stickyHead && 'sticky top-0 z-10', compact ? 'text-[11.5px] font-bold' : 'text-[11px] font-bold')}>
          {groups && (
            <tr className={GROUP_ROW_HEIGHT}>
              {rank && <th scope="col" className={cn(headCell(false, 'top-0'))} />}
              {groups.map((group, index) => {
                const pin = pinned(index) && group.span === 1
                return (
                  <th
                    key={group.key}
                    scope="colgroup"
                    colSpan={group.span}
                    className={cn('whitespace-nowrap px-2 py-0 text-left text-[var(--color-text-tertiary)]', GROUP_ROW_HEIGHT, gridLines(pin), headCell(pin, 'top-0'))}
                    style={COMPACT_GROUP}
                  >
                    {group.label}
                  </th>
                )
              })}
            </tr>
          )}
          <tr className={compact ? 'h-[34px]' : 'border-b border-[var(--color-border-default)]'}>
            {rank && <th scope="col" className="whitespace-nowrap px-1.5 py-2 text-right">順位</th>}
            {columns.map((column, index) => {
              const active = sort && (column.sortKeys ? column.sortKeys.some((item) => item.key === sort.key) : column.sortKey && sort.key === column.sortKey) ? sort.dir : null
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={active ? (active === 'desc' ? 'descending' : 'ascending') : undefined}
                  className={cn('whitespace-nowrap px-2', compact ? 'py-0' : 'py-2', alignClass(column), column.wideOnly && WIDE_ONLY, gridLines(pinned(index)), headCell(pinned(index), headTop))}
                  style={compact ? COMPACT_HEAD : undefined}
                >
                  {column.sortKeys && onSort ? (
                    <span className={cn('inline-flex whitespace-nowrap', alignClass(column))}>
                      {column.sortKeys.map((item, keyIndex) => (
                        <Fragment key={item.key}>
                          {keyIndex > 0 && <span aria-hidden>・</span>}
                          <button type="button" onClick={() => onSort(item.key)} className={cn('whitespace-nowrap font-inherit hover:text-[var(--color-brand-800)]', sort?.key === item.key && 'text-[var(--color-brand-800)]')}>
                            {item.label}{sort?.key === item.key && <span aria-hidden>{sort.dir === 'desc' ? ' ▼' : ' ▲'}</span>}
                          </button>
                        </Fragment>
                      ))}
                    </span>
                  ) : column.sortKey && onSort ? (
                    <button type="button" onClick={() => onSort(column.sortKey!)} className={cn('w-full whitespace-nowrap font-inherit hover:text-[var(--color-brand-800)]', alignClass(column), active && 'text-[var(--color-brand-800)]')}>
                      {column.label}{active && <span aria-hidden>{active === 'desc' ? ' ▼' : ' ▲'}</span>}
                    </button>
                  ) : column.label}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody className={compact ? undefined : 'divide-y divide-[var(--color-border-subtle)]'}>
          {rows.map((row, rowIndex) => {
            const node = expandedRow?.(row)
            // null・undefined・false（`open && <X />` の形）は開かない
            const expanded = node == null || node === false ? null : node
            // 開く行を使う表では、1 行おきの色を順番で付ける（間に入る開いた行で色がずれないように）。開いた行は brand-50
            const background = !expandedRow
              ? (compact ? 'bg-[var(--color-surface-base)] even:bg-[var(--color-surface-subtle)]' : null)
              : expanded != null ? 'bg-[var(--color-brand-50)]'
              : compact && rowIndex % 2 === 1 ? 'bg-[var(--color-surface-subtle)]' : compact ? 'bg-[var(--color-surface-base)]' : null
            return <Fragment key={rowKey(row)}>
            <tr
              className={cn(
                compact ? cn('h-[30px]', background, 'hover:bg-[var(--color-surface-muted)]') : cn(background, 'hover:bg-[var(--color-surface-subtle)]'),
                typeof rowClassName === 'function' ? rowClassName(row) : rowClassName,
              )}
            >
              {rank && <td className="whitespace-nowrap px-1.5 py-2 text-right font-black tabular-nums text-[var(--color-text-tertiary)]">{rank(row)}</td>}
              {columns.map((column, index) => (
                <td
                  key={column.key}
                  title={column.title?.(row)}
                  className={cn(
                    'whitespace-nowrap px-2',
                    compact ? 'py-0' : 'py-2',
                    alignClass(column),
                    compact && column.align === 'right' && 'tabular-nums',
                    column.wideOnly && WIDE_ONLY,
                    gridLines(pinned(index)),
                    pinned(index) && 'sticky left-0 z-10 bg-inherit',
                    typeof column.className === 'function' ? column.className(row) : column.className,
                  )}
                >
                  {column.cell(row)}
                </td>
              ))}
            </tr>
            {expanded != null && (
              <tr className={expandedRowClassName}>
                {/* 表が箱より広くても、中身は箱の見えている幅で折り返し、横に動かしても左に止める（1280 で「注意すべき事実」が右で切れた。12/30） */}
                <td colSpan={columns.length + (rank ? 1 : 0)} className="border-b border-[var(--color-brand-200)] p-0"><div className="sticky left-0 w-[100cqw]">{expanded}</div></td>
              </tr>
            )}
            </Fragment>
          })}
        </tbody>
      </table>
    </div>
    {card && <div className="divide-y divide-[var(--color-border-default)] sm:hidden">{rows.map((row) => <article key={rowKey(row)} className="px-3 py-3">{card(row)}</article>)}</div>}
  </>
}
