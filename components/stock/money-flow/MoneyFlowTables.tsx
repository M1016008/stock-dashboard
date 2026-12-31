'use client'

import type { FlowCrossCheck } from '@/lib/money-flow-diagrams'
import { bigChanges, checkRows, indicators, summaryLine, watchPoints, type TablePeriod } from '@/lib/money-flow-tables'
import { formatYen } from '@/lib/money-flow-view'

/** お金の流れのくわしい表 (PR-C 2 本目): the six indicators and the line above the diagrams, the checks below them. */

/** The six indicators, each with its change from the year before or why there is none. */
export function MoneyFlowIndicators({ current, prior }: { current: TablePeriod; prior: TablePeriod | null }) {
  const summary = summaryLine(current)
  const items = indicators(current, prior)
  // Owner 12/31: one reason for all six (another standard, no year before) is written once under the boxes.
  const reasons = new Set(items.map((item) => ('reason' in item.change ? item.change.reason : null)))
  const shared = reasons.size === 1 && [...reasons][0] !== '前期と比べられない' ? [...reasons][0] : null
  return (
    <div className="space-y-2 px-4 sm:px-5">
      <dl className="grid grid-cols-2 gap-px border border-[var(--color-border-soft)] bg-[var(--color-border-soft)] sm:grid-cols-3 xl:grid-cols-6">
        {items.map((item) => (
          <div key={item.label} className="bg-white px-3 py-2">
            <dt className="text-[11px] text-[var(--color-text-tertiary)]">{item.label}</dt>
            <dd className="text-[16px] font-bold tabular-nums text-[var(--color-text-primary)]">{item.text}</dd>
            {item.reason && <dd className="text-[11px] text-[var(--color-text-secondary)]">{item.reason}</dd>}
            <dd className="text-[11px] tabular-nums text-[var(--color-text-secondary)]">
              {'text' in item.change ? <>前期から {item.change.text}</> : shared || (item.reason && item.change.reason === '前期と比べられない') ? null : `前期比：${item.change.reason}`}
            </dd>
          </div>
        ))}
      </dl>
      {shared && <p className="text-[11px] text-[var(--color-text-secondary)]">前期比：{shared}</p>}
      {summary && <p className="text-[13px] text-[var(--color-text-primary)]">{summary}</p>}
    </div>
  )
}

/** Below the diagrams: 3表のつながりの照合 (the differences shown), 確認したい点, and the B/S items that moved most. */
export function MoneyFlowChecks({ current, prior, checks }: { current: TablePeriod; prior: TablePeriod | null; checks: FlowCrossCheck[] }) {
  const rows = checkRows(checks)
  const points = watchPoints(current, prior)
  const changes = bigChanges(current, prior)
  return (
    <div className="grid gap-5 px-4 py-3 sm:px-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="min-w-0 space-y-4">
        <div>
          <h4 className="text-[13px] font-bold text-[var(--color-text-primary)]">3表のつながりの照合</h4>
          <p className="text-[11px] text-[var(--color-text-tertiary)]">同じ有報の前期の数字と比べる。差額は隠さずに出す。</p>
          {rows.length === 0 ? <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">前期の値が無いので照合できない</p> : (
            <>
            {/* A phone (390): one block per row, the three numbers under the label (the table would hide them off the side). */}
            <ul className="mt-1 text-[12px] tabular-nums sm:hidden">
              {rows.map((row) => (
                <li key={row.label} className="border-t border-[var(--color-border-soft)] py-1.5">
                  <p className="text-[var(--color-text-primary)]">{row.label}</p>
                  <p className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">
                    計算 {row.computed}　B/S {row.balanceSheet}　{row.difference}
                  </p>
                </li>
              ))}
            </ul>
            <div className="mt-1 hidden overflow-x-auto sm:block">
              <table className="w-full min-w-[520px] text-[12px] tabular-nums">
                <thead className="text-left text-[11px] text-[var(--color-text-tertiary)]">
                  <tr><th className="py-1 font-medium">つながり</th><th className="text-right font-medium">計算した値</th><th className="text-right font-medium">B/S の動き</th><th className="text-right font-medium">差額</th></tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.label} className="border-t border-[var(--color-border-soft)]">
                      <td className="py-1.5 pr-3 text-[var(--color-text-primary)]">{row.label}</td>
                      <td className="text-right">{row.computed}</td>
                      <td className="text-right">{row.balanceSheet}</td>
                      <td className="text-right">{row.difference}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1 text-[11px] text-[var(--color-text-tertiary)]">買収・売却・為替などでも差が出るので、一致しないことが間違いとは限りません。</p>
            </>
          )}
        </div>
        <div>
          <h4 className="text-[13px] font-bold text-[var(--color-text-primary)]">確認したい点</h4>
          <ul className="mt-1 space-y-1 text-[12px] text-[var(--color-text-primary)]">
            {points.length ? points.map((point) => <li key={point} className="border-l-2 border-[var(--color-border-strong)] pl-2">{point}</li>)
              : <li className="text-[var(--color-text-secondary)]">この期は、決めた条件に当たるものはありません</li>}
          </ul>
          <p className="mt-1 text-[11px] text-[var(--color-text-tertiary)]">観測した事実であり、売買のサインではありません。</p>
        </div>
      </div>
      <div className="min-w-0">
        <h4 className="text-[13px] font-bold text-[var(--color-text-primary)]">前期からの変化が大きい項目（B/S）</h4>
        {changes.reason ? <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">{changes.reason}</p> : (
          <ul className="mt-1 text-[12px] tabular-nums">
            {changes.rows.map((row) => (
              <li key={row.key} className="flex justify-between gap-3 border-b border-[var(--color-border-soft)] py-1.5">
                <span className="text-[var(--color-text-primary)]">{row.label}</span>
                <span className="text-[var(--color-text-primary)]">{row.change > 0 ? '+' : ''}{formatYen(row.change)}<span className="ml-2 text-[var(--color-text-tertiary)]">総資産の {row.share}</span></span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
