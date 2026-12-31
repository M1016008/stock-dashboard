'use client'

import { trend, type TablePeriod } from '@/lib/money-flow-tables'
import { MONEY_FLOW_LOOK } from '@/lib/money-flow-view'

/**
 * 5 期の推移: a row per indicator, a column per period (oldest first), and a small line that breaks where the periods
 * are not compared (another standard, or not 12 months long: owner 12/31), with the mark and why under the table.
 */
export function MoneyFlowTrend({ periods }: { periods: TablePeriod[] }) {
  const data = trend(periods)
  const broken = new Set(data.breaks.map((one) => one.at))
  const notes = [...new Set(data.rows.flatMap((row) => (row.note ? [row.note] : [])))]
  // Owner 12/31: one period has no 推移 to draw.
  const spark = data.columns.length > 1
  return (
    <div className="px-4 py-3 sm:px-5">
      <p className="text-[11px] text-[var(--color-text-tertiary)]">日数は期末残高で計算。期ごとに別の有報の値。</p>
      <div className="mt-1 overflow-x-auto">
        <table className="w-full text-[11px] tabular-nums sm:min-w-[640px] sm:text-[12px]">
          <thead className="text-[11px] text-[var(--color-text-tertiary)]">
            <tr>
              <th className="py-1 text-left font-medium">指標</th>
              {data.columns.map((column, index) => (
                <th key={column.label} className={`px-2 text-right font-medium ${broken.has(index) ? 'border-l-2 border-[var(--color-border-strong)]' : ''}`}>
                  <span className="hidden sm:inline">{column.label}</span>
                  {/* A phone: 「23/3」 so that five periods fit beside the names. */}
                  <span className="sm:hidden">{column.label.replace(/^\d\d(\d\d)年(\d+)月期$/, '$1/$2')}</span>
                  {column.mark && <span className="mt-0.5 block font-bold text-[var(--color-text-secondary)]">▲<span className="hidden sm:inline"> {column.mark}</span></span>}
                </th>
              ))}
              {spark && <th className="hidden w-[96px] px-2 text-left font-medium sm:table-cell">推移</th>}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row.label} className="border-t border-[var(--color-border-soft)]">
                <td className="py-1.5 pr-2 text-[var(--color-text-primary)]">{row.label}</td>
                {row.cells.map((cell, index) => (
                  <td key={data.columns[index].label} className={`px-1 text-right sm:px-2 ${broken.has(index) ? 'border-l-2 border-[var(--color-border-strong)]' : ''}`}>{cell.text}</td>
                ))}
                {spark && <td className="hidden px-2 sm:table-cell"><Spark values={row.cells.map((cell) => cell.value)} broken={broken} /></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(data.breaks.length > 0 || notes.length > 0 || data.columns.some((column) => column.mark)) && (
        <ul className="mt-2 space-y-0.5 text-[11px] text-[var(--color-text-secondary)]">
          {data.columns.flatMap((column) => (column.mark ? [<li key={`mark-${column.label}`} className="sm:hidden">▲ {column.label}：{column.mark}</li>] : []))}
          {data.breaks.map((one) => <li key={one.at}>▲ {data.columns[one.at - 1].label} と {data.columns[one.at].label} の間：{one.reason}。線をつながない。</li>)}
          {notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
    </div>
  )
}

/** A small line per row: a stretch per run of compared periods with values; no line across a break or a 「—」. */
function Spark({ values, broken }: { values: Array<number | null>; broken: Set<number> }) {
  const width = 88
  const height = 22
  const known = values.filter((value): value is number => value != null)
  if (known.length === 0) return null
  const low = Math.min(...known)
  const high = Math.max(...known)
  const x = (index: number) => (values.length === 1 ? width / 2 : 3 + (index * (width - 6)) / (values.length - 1))
  const y = (value: number) => (high === low ? height / 2 : 3 + ((high - value) * (height - 6)) / (high - low))
  const runs: Array<Array<[number, number]>> = []
  values.forEach((value, index) => {
    if (value == null) { runs.push([]); return }
    if (index === 0 || broken.has(index) || runs.length === 0) runs.push([])
    runs[runs.length - 1].push([x(index), y(value)])
  })
  return (
    <svg width={width} height={height} aria-hidden="true" className="block">
      {runs.filter((run) => run.length > 1).map((run) => (
        <polyline key={run[0].join()} points={run.map((point) => point.join(',')).join(' ')} fill="none" stroke={MONEY_FLOW_LOOK.ink.small} strokeWidth={1.5} />
      ))}
      {values.map((value, index) => value != null && <circle key={index} cx={x(index)} cy={y(value)} r={2} fill={MONEY_FLOW_LOOK.ink.amount} />)}
    </svg>
  )
}
