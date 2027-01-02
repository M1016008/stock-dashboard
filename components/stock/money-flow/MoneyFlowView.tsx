'use client'

import { useEffect, useState } from 'react'
import { ArrowRightLeft, Columns2, ListChecks, TrendingUp } from 'lucide-react'
import { ErrorBlock, LoadingBlock, PanelSection, Segmented, UnavailableNote } from '@/components/stock/fundamentals/primitives'
import { useFundamentalReadModel } from '@/components/stock/fundamentals/useFundamentalReadModel'
import { MoneyFlowSankey } from '@/components/stock/money-flow/MoneyFlowSankey'
import { DiagramNotes, SelectedFlowItem } from '@/components/stock/money-flow/MoneyFlowNotes'
import { MoneyFlowChecks, MoneyFlowIndicators } from '@/components/stock/money-flow/MoneyFlowTables'
import { MoneyFlowCompare } from '@/components/stock/money-flow/MoneyFlowCompare'
import { MoneyFlowTrend } from '@/components/stock/money-flow/MoneyFlowTrend'
import type { TablePeriod } from '@/lib/money-flow-tables'
import type { FlowDiagram, FlowPeriod } from '@/lib/money-flow-diagrams'
import type { MoneyFlowPeriod, MoneyFlowReadModel } from '@/lib/server/money-flow-read-model'
import {
  diagramBase, diagramProblem, itemName, moneyFlowScreen, periodLabel, periodMarks, SCREEN_STATEMENTS, type ScreenStatement,
} from '@/lib/money-flow-view'

/**
 * 財務 › お金の流れ (PR-C, first part): the P/L, C/F and B/S of one annual report as diagrams, a period to choose, and
 * what a chosen item is. The diagrams and the notes take any company's diagrams (a US company would bring its own API
 * and amount format); this part reads the Japanese API (EDINET).
 */
export function MoneyFlowView({ ticker, analysisDate }: { ticker: string; analysisDate: string | null }) {
  const { model, loading, error, retry } = useFundamentalReadModel<MoneyFlowReadModel>('/api/money-flow/', ticker, analysisDate)
  const [chosenEnd, setChosenEnd] = useState<string | null>(null)
  const [selected, setSelected] = useState<{ statement: ScreenStatement; id: string } | null>(null)

  // Esc lets the chosen item go wherever the focus is (the period buttons, the explanation), as the lead says.
  useEffect(() => {
    if (!selected) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelected(null) }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [selected])

  const screen = moneyFlowScreen(model, loading, error)
  if (screen.kind === 'loading') return <LoadingBlock label="お金の流れを読み込んでいます..." />
  if (screen.kind === 'error') return <ErrorBlock label={screen.text} onRetry={retry} />
  if (screen.kind !== 'diagrams') return <div className="px-4 sm:px-5"><UnavailableNote>{screen.text}</UnavailableNote></div>
  if (!model) return null

  // The API gives the newest first, five at most.
  const period: MoneyFlowPeriod = model.periods.find((candidate) => candidate.periodEnd === chosenEnd) ?? model.periods[0]
  const flow: FlowPeriod | null = period.flow.current
  const standard = flow?.standard ?? (period.accountingStandard === 'IFRS' ? 'ifrs' : 'japan')
  const marks = periodMarks(period)
  const choose = (end: string) => { setChosenEnd(end); setSelected(null) }
  // The report before this one, for a change of standard (owner 12/31: not compared across it, though this report restates).
  const older = model.periods[model.periods.indexOf(period) + 1]
  const olderStandard = older ? older.flow.current?.standard ?? (older.accountingStandard === 'IFRS' ? 'ifrs' : 'japan') : null
  const current: TablePeriod = {
    periodEnd: period.periodEnd, flow, months: period.months.current, scope: period.scope,
    changedFrom: period.standardChanged ? olderStandard : null,
  }
  const prior: TablePeriod | null = period.flow.prior
    ? { periodEnd: period.flow.prior.periodEnd, flow: period.flow.prior, months: period.months.prior, scope: period.scope } : null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 sm:px-5">
        <Segmented label="期" options={model.periods.map((candidate) => ({ value: candidate.periodEnd, label: periodLabel(candidate.periodEnd) }))}
          value={period.periodEnd} onChange={choose} />
        <p className="text-[11px] text-[var(--color-text-tertiary)]">
          有価証券報告書 {period.document.id}（{period.document.publishedAt.slice(0, 10)} 提出）・{period.scope === 'consolidated' ? '連結' : '単体'}
          {marks.map((mark) => <span key={mark} className="ml-2 border border-[var(--color-border-default)] px-1.5 py-0.5 font-bold text-[var(--color-text-secondary)]">{mark}</span>)}
        </p>
      </div>

      {flow && <MoneyFlowIndicators current={current} prior={prior} />}

      {SCREEN_STATEMENTS.map(({ id, title, base: baseName }) => {
        const diagram: FlowDiagram | null = period.diagrams?.[id] ?? null
        const problem = diagramProblem(diagram, period.check)
        const base = diagramBase(flow, id)
        const chosen = selected?.statement === id && diagram?.ok ? [...diagram.nodes, ...diagram.aside].find((node) => node.id === selected.id) ?? null : null
        const rest = chosen && diagram?.ok ? diagram.rests.find((candidate) => candidate.id === chosen.id) : undefined
        return (
          <PanelSection key={id} id={`money-flow-${id}`} icon={ArrowRightLeft} title={title}
            lead={`割合は${baseName}に対する割合。項目を押すと、つながる項目だけが濃く残り、下に説明が出ます（もう一度押すか Esc で戻る）。`}>
            {problem || !diagram?.ok ? <UnavailableNote>{problem}</UnavailableNote> : (
              <>
                <MoneyFlowSankey diagram={diagram} title={title} base={base} selected={chosen ? chosen.id : null}
                  onSelect={(node) => setSelected(node ? { statement: id, id: node } : null)} />
                <DiagramNotes diagram={diagram} standard={standard} />
                {chosen && (
                  <div className="mt-3 max-w-[560px]">
                    <SelectedFlowItem node={chosen} statement={title} base={base}
                      rest={rest ? { standsFor: rest.standsFor.map((key) => itemName(key, standard)), note: rest.note } : undefined} />
                  </div>
                )}
              </>
            )}
          </PanelSection>
        )
      })}

      {flow && (
        <PanelSection id="money-flow-checks" icon={ListChecks} title="照合と確認したい点">
          <MoneyFlowChecks current={current} prior={prior} checks={period.crossChecks} />
        </PanelSection>
      )}
      <PanelSection id="money-flow-trend" icon={TrendingUp} title={model.periods.length > 1 ? '5 期の推移' : '主な指標'}>
        <MoneyFlowTrend periods={model.periods.map((one) => ({ periodEnd: one.periodEnd, flow: one.flow.current, months: one.months.current, scope: one.scope }))} />
      </PanelSection>
      <PanelSection id="money-flow-compare" icon={Columns2} title="2 期・2 社を比べる"
        lead="選んだ期を、前の期か、会社四季報の比較会社・同じ業種の会社と比べる。割合は売上高（B/S は総資産）に対する割合。">
        <MoneyFlowCompare key={period.periodEnd} model={model} period={period} analysisDate={analysisDate} />
      </PanelSection>
    </div>
  )
}
