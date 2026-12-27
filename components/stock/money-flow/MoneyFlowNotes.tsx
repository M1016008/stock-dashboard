'use client'

import type { FlowNode } from '@/lib/money-flow-diagrams'
import { elementNames, FLOW_KIND_LABELS, formatShare, formatYen } from '@/lib/money-flow-view'

/**
 * The item chosen in a diagram. 元の科目: the item's Japanese name first, the elements read small beside it (owner
 * decision 2026-12-28); a rest has none, it is what is left of its total.
 */
export function SelectedFlowItem({ node, statement, base, rest }: {
  node: FlowNode
  statement: string
  base: number | null
  /** For a rest: what it stands for (item names) and what the API says of it. */
  rest?: { standsFor: string[]; note?: string }
}) {
  const value = node.value
  const amount = value?.value ?? node.flow
  const elements = value && value.kind !== 'difference' ? elementNames(value) : []
  return (
    <section aria-label="選んだ項目" className="border border-[var(--color-border-soft)] bg-white px-4 py-3 text-[12px] text-[var(--color-text-primary)]">
      <p className="text-[11px] text-[var(--color-text-tertiary)]">選んだ項目・{statement}</p>
      <h3 className="mt-0.5 text-[15px] font-bold">{node.label}</h3>
      <p className="mt-1 text-[22px] font-bold leading-tight tabular-nums">
        {formatYen(amount)}
        <span className="ml-2 text-[12px] font-medium text-[var(--color-text-secondary)]">{formatShare(amount, base)}</span>
      </p>
      <dl className="mt-2 grid grid-cols-[64px_minmax(0,1fr)] gap-x-2 gap-y-1">
        <dt className="text-[var(--color-text-tertiary)]">区別</dt>
        <dd>{value ? FLOW_KIND_LABELS[value.kind] : '途中の合計'}{value?.includesOther ? '（その他を含む）' : ''}{node.opposite ? '・マイナスのため反対側に置いた' : ''}</dd>
        <dt className="text-[var(--color-text-tertiary)]">元の科目</dt>
        <dd>
          {value?.kind === 'difference' ? '（差し引きで計算）' : <>{node.label}{value?.kind === 'sum_of_parts' ? '（内訳の合計）' : ''}</>}
          {elements.length > 0 && <span className="block break-all text-[11px] text-[var(--color-text-tertiary)]">{elements.join(value?.kind === 'sum_of_parts' ? ' ＋ ' : '、')}</span>}
          {rest && rest.standsFor.length > 0 && <span className="block text-[11px] text-[var(--color-text-tertiary)]">この中に含まれるもの：{rest.standsFor.join('・')}</span>}
          {rest?.note && <span className="block text-[11px] text-[var(--color-text-tertiary)]">{rest.note}</span>}
        </dd>
        {value && <>
          <dt className="text-[var(--color-text-tertiary)]">書類</dt>
          <dd className="tabular-nums">{value.documentId}（{value.publishedAt.slice(0, 10)} 提出）</dd>
        </>}
      </dl>
    </section>
  )
}
