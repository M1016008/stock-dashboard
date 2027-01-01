'use client'

import { useEffect, useState } from 'react'
import { Segmented, UnavailableNote } from '@/components/stock/fundamentals/primitives'
import { MoneyFlowSankey } from '@/components/stock/money-flow/MoneyFlowSankey'
import { answerFor, compareTargets, comparePolicy, compareView, nearestPeriod, restated, type Side } from '@/lib/money-flow-compare'
import type { MoneyFlowPeriod, MoneyFlowReadModel } from '@/lib/server/money-flow-read-model'
import { diagramBase, diagramProblem, periodLabel, SCREEN_STATEMENTS, type ScreenStatement } from '@/lib/money-flow-view'

/**
 * 2 期・2 社を比べる (PR-C 3 本目): this period against an earlier one or another company's, in shares of sales (total
 * assets on the B/S): the two diagrams side by side, the items that differ most and the indicators. The mock's two
 * greys (no red or blue: nothing here goes up or down in price).
 */
const INK = { a: '#334155', b: '#A8B4C4' }

const side = (period: MoneyFlowPeriod, label: string): Side => ({
  periodEnd: period.periodEnd, flow: period.flow.current, months: period.months.current, scope: period.scope, label, changedFrom: null,
})

export function MoneyFlowCompare({ model, period, analysisDate }: {
  model: MoneyFlowReadModel; period: MoneyFlowPeriod; analysisDate: string | null
}) {
  const targets = compareTargets(model.periods.map((one) => one.periodEnd), period.periodEnd, model.candidates)
  const choosable = targets.filter((target) => target.value)
  const [chosen, setChosen] = useState<string | null>(null)
  const [statement, setStatement] = useState<ScreenStatement>('pl')
  const value = choosable.some((target) => target.value === chosen) ? chosen : choosable[0]?.value ?? null
  const other = value?.startsWith('c:') ? value.slice(2) : null
  // On a phone the comparison comes first and the two diagrams open with a button (owner 1/1: at 304px two narrow
  // diagrams cannot be read); from lg both are side by side as before.
  const [diagramsOpen, setDiagramsOpen] = useState(false)
  const [loaded, setLoaded] = useState<{ ticker: string; asOf: string | null; model: MoneyFlowReadModel | null; error: boolean } | null>(null)

  // Another company's answer, read only when it is chosen.
  useEffect(() => {
    if (!other) return
    const controller = new AbortController()
    const query = analysisDate ? `?as_of=${encodeURIComponent(analysisDate)}` : ''
    fetch(`/api/money-flow/${encodeURIComponent(other)}${query}`, { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then((payload: MoneyFlowReadModel) => setLoaded({ ticker: other, asOf: analysisDate, model: payload, error: false }))
      .catch(() => { if (!controller.signal.aborted) setLoaded({ ticker: other, asOf: analysisDate, model: null, error: true }) })
    return () => controller.abort()
  }, [other, analysisDate])

  if (targets.length === 0) return <div className="px-4 py-3 sm:px-5"><UnavailableNote>比べる前の期も、比べる会社もありません。</UnavailableNote></div>

  // Two periods of this company are named by the period; against another company, 「この会社」 and its name.
  let a = side(period, `${other ? 'この会社 ' : ''}${periodLabel(period.periodEnd)}`)
  let b: Side | null = null
  let bPeriod: MoneyFlowPeriod | null = null
  let waiting: string | null = null
  let restatedNote: string | null = null
  if (value?.startsWith('p:')) {
    bPeriod = model.periods.find((one) => one.periodEnd === value.slice(2)) ?? null
    const older = model.periods[model.periods.indexOf(period) + 1]
    // Only when this report's year before is that period (a report missing between them: its own figures, Codex CMP-r2).
    if (bPeriod && bPeriod === older && period.flow.prior && period.flow.prior.periodEnd === bPeriod.periodEnd) {
      // The year before: this report's figures for it (restated if so), as the detailed tables do; across a change of
      // standard not compared (owner 12/31). Its diagram is its own report's (Codex CMP-r1).
      const olderStandard = older.flow.current?.standard ?? (older.accountingStandard === 'IFRS' ? 'ifrs' : 'japan')
      a = { ...a, changedFrom: period.standardChanged ? olderStandard : null }
      b = { periodEnd: period.flow.prior.periodEnd, flow: period.flow.prior, months: period.months.prior, scope: period.scope,
        label: periodLabel(bPeriod.periodEnd), changedFrom: null }
      if (restated(period.flow.prior, older.flow.current)) {
        restatedNote = `${periodLabel(bPeriod.periodEnd)}の数値は、${periodLabel(period.periodEnd)}の有報で直された値（修正再表示）で比べる。図はその期の有報のまま。`
      }
    } else if (bPeriod) b = side(bPeriod, periodLabel(bPeriod.periodEnd))
  } else if (other) {
    const answer = answerFor(loaded, other, analysisDate)
    const label = targets.find((target) => target.value === value)?.label ?? other
    if (!answer) waiting = `${label}の数値を読み込んでいます...`
    else if (answer.error || !answer.model || answer.model.coverage !== 'covered') waiting = `${label}の数値を読めませんでした。`
    else {
      bPeriod = nearestPeriod(answer.model.periods, period.periodEnd)
      if (bPeriod) b = side(bPeriod, `${label.replace(/（\d+[A-Z]?）$/, '')} ${periodLabel(bPeriod.periodEnd)}`)
    }
  }
  const policy = b ? comparePolicy(a, b, !other) : null
  const view = b && policy ? compareView(a, b, statement, policy) : null
  const groups: Array<[string, typeof targets]> = [
    ['この会社の前の期', targets.filter((target) => target.group === 'period')],
    ['会社四季報の比較会社', targets.filter((target) => target.group === 'rival')],
    ['同じ業種（60 分類）', targets.filter((target) => target.group === 'category')],
  ]

  return (
    <div className="space-y-3 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex min-w-0 items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]">
          <span className="shrink-0 whitespace-nowrap">比べる相手</span>
          <select className="min-w-0 max-w-[260px] border border-[var(--color-border-default)] bg-white px-2 py-1 text-[12px] text-[var(--color-text-primary)]"
            value={value ?? ''} onChange={(event) => setChosen(event.target.value)}>
            {groups.filter(([, list]) => list.length > 0).map(([title, list]) => (
              <optgroup key={title} label={title}>
                {list.map((target) => (
                  <option key={`${target.group}-${target.label}`} value={target.value ?? ''} disabled={!target.value}>
                    {target.label}{target.note ? `（${target.note}）` : ''}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <Segmented label="比べる表" options={SCREEN_STATEMENTS.map((one) => ({ value: one.id, label: one.id === 'pl' ? 'P/L' : one.id === 'cf' ? 'C/F' : 'B/S' }))}
          value={statement} onChange={setStatement} />
      </div>

      {!value && <UnavailableNote>選べる相手がありません（数値の無い会社・コードの無い会社は選べない）。</UnavailableNote>}
      {waiting && <p className="text-[12px] text-[var(--color-text-secondary)]">{waiting}</p>}
      {b && !view && <UnavailableNote>どちらかの期に図の数値がありません。</UnavailableNote>}
      {b && view && policy && bPeriod && (
        <>
          {restatedNote && <p className="border-l-2 border-[var(--color-border-strong)] pl-2 text-[12px] text-[var(--color-text-primary)]">{restatedNote}</p>}
          {policy.warnings.map((warning) => <p key={warning} className="border-l-2 border-[var(--color-border-strong)] pl-2 text-[12px] text-[var(--color-text-primary)]">{warning}</p>)}
          {policy.stop && <p className="text-[12px] text-[var(--color-text-secondary)]">差：{policy.stop}（値だけを並べる）</p>}
          {view.comparison.reason && <p className="text-[12px] text-[var(--color-text-secondary)]">{view.comparison.reason}</p>}
          <p className="text-[13px] text-[var(--color-text-primary)]">{view.summary}</p>

          <div className="flex flex-col gap-4">
          <div className="order-2 lg:order-1">
          <button type="button" aria-expanded={diagramsOpen} onClick={() => setDiagramsOpen(!diagramsOpen)}
            className="border border-[var(--color-border-default)] px-2 py-1 text-[12px] text-[var(--color-text-primary)] lg:hidden">
            {diagramsOpen ? '図を閉じる' : '図を見る（2 つの図）'}
          </button>
          <div className={`${diagramsOpen ? 'mt-3 grid' : 'hidden'} gap-4 lg:mt-0 lg:grid lg:grid-cols-2`}>
            {[{ one: a, of: period, ink: INK.a }, { one: b, of: bPeriod, ink: INK.b }].map(({ one, of, ink }) => {
              // The diagram is its own report's: its base (100%) and standard too, not this report's restated year.
              const diagram = of.diagrams?.[statement] ?? null
              const problem = diagramProblem(diagram, of.check)
              return (
                <section key={one.label} className="min-w-0">
                  <h4 className="flex items-center gap-1.5 text-[13px] font-bold text-[var(--color-text-primary)]">
                    <i className="inline-block h-2.5 w-2.5" style={{ background: ink }} aria-hidden="true" />{one.label}
                  </h4>
                  <p className="text-[11px] text-[var(--color-text-tertiary)]">{of.flow.current?.standard === 'ifrs' ? 'IFRS' : '日本基準'}・{statement === 'bs' ? '総資産' : '売上高'}を 100% とした割合</p>
                  {problem || !diagram?.ok ? <UnavailableNote>{problem}</UnavailableNote>
                    : <MoneyFlowSankey diagram={diagram} title={one.label} base={diagramBase(of.flow.current, statement)} selected={null} onSelect={() => {}} />}
                </section>
              )
            })}
          </div>
          </div>

          <div className="order-1 grid gap-5 lg:order-2 lg:grid-cols-2">
            <Bars title={view.rowsTitle} note={`割合（%）。左が ${a.label}、右が ${b.label}。差は表示した値どうしの差`} rows={view.rows.map((row) => ({ ...row, label: row.other ? `${row.label}（その他を含む）` : row.label }))} />
            <Bars title="主な指標の差" note={policy.noTurnover ?? '規模が違っても比べられる指標だけ。棒は行ごとに長さをそろえる'} rows={view.indicators} perRow />
          </div>
          </div>
        </>
      )}
    </div>
  )
}

/** Two bars a row (the chosen period dark, the other light; below zero hatched), the values and the difference. */
function Bars({ title, note, rows, perRow = false }: {
  title: string; note: string; perRow?: boolean
  rows: Array<{ key: string; label: string; a: string; b: string; difference: string; aValue: number | null; bValue: number | null }>
}) {
  const all = Math.max(1e-9, ...rows.flatMap((row) => [Math.abs(row.aValue ?? 0), Math.abs(row.bValue ?? 0)]))
  const bar = (value: number | null, scale: number, ink: string) => (
    <i className="block h-1.5" style={{
      width: `${value == null ? 0 : (Math.abs(value) / scale) * 100}%`,
      background: value != null && value < 0 ? `repeating-linear-gradient(45deg, ${ink} 0 2px, transparent 2px 4px)` : ink,
    }} />
  )
  return (
    <div className="min-w-0">
      <h4 className="text-[13px] font-bold text-[var(--color-text-primary)]">{title}</h4>
      <p className="text-[11px] text-[var(--color-text-tertiary)]">{note}</p>
      <ul className="mt-1 text-[12px] tabular-nums">
        {rows.map((row) => {
          const scale = perRow ? Math.max(1e-9, Math.abs(row.aValue ?? 0), Math.abs(row.bValue ?? 0)) : all
          return (
            <li key={row.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-b border-[var(--color-border-soft)] py-1.5">
              <span className="text-[var(--color-text-primary)]">{row.label}</span>
              <span className="whitespace-nowrap text-right text-[var(--color-text-secondary)]">{row.a} / {row.b}　差 {row.difference}</span>
              <span className="col-span-2 mt-1 space-y-0.5">{bar(row.aValue, scale, INK.a)}{bar(row.bValue, scale, INK.b)}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
