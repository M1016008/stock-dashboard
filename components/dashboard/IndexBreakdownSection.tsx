// ホームの区切り「前の日の日経平均の内訳」（設計書 8-1）。読むのは lib/server/index-breakdown.ts（係数・除数は出さない）。
// 表がまだ無い・読めないときは、区切りの中に短い文だけを出し、ほかの区切りは止めない。
// 固定の一覧（lib/market-universe.ts）と公式の構成銘柄が違えば、黄土色の 1 行で出す（次の入れ替えの直し漏れに気づくため）。
import { getIndexBreakdownSummary, type Contributor, type SectorPoints, type StageCounts } from '@/lib/server/index-breakdown'
import { fixedListDifferenceLine } from '@/lib/index-breakdown/membership'
import { INDEX_BREAKDOWN_NOTICE } from '@/lib/index-breakdown/notice'

const yen = (value: number, digits = 2) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(value).toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
const pct = (value: number | null) => (value === null ? '—' : `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(value).toFixed(2)}%`)
const tone = (value: number) => (value > 0 ? 'text-[var(--color-price-up)]' : value < 0 ? 'text-[var(--color-price-down)]' : 'text-[var(--color-price-flat)]')

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="border-y border-[var(--color-border-soft)] py-4 text-[12px] text-[var(--color-text-secondary)]">{children}</p>
}

function Caution({ children }: { children: React.ReactNode }) {
  return <p className="border-l-[3px] border-l-[var(--color-market-amber)] pl-2 text-[12px] text-[var(--color-text-secondary)]">{children}</p>
}

function List({ title, items }: { title: string; items: Array<Contributor | SectorPoints> }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-1 text-[12px] font-medium text-[var(--color-text-secondary)]">{title}</h3>
      {items.length === 0 ? <p className="text-[12px] text-[var(--color-text-tertiary)]">なし</p> : (
        <ul className="divide-y divide-[var(--color-border-soft)] border-y border-[var(--color-border-soft)]">
          {items.map((item) => (
            <li key={'ticker' in item ? item.ticker : item.groupKey} className="flex items-baseline justify-between gap-3 py-1.5 text-[13px]">
              <span className="min-w-0 truncate">{'ticker' in item ? <><span className="mr-1.5 tabular-nums text-[var(--color-text-tertiary)]">{item.ticker}</span>{item.name}</> : `${item.groupName}（${item.members}）`}</span>
              <span className={`shrink-0 whitespace-nowrap tabular-nums ${tone(item.points)}`}>{yen(item.points, 1)} 円</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const shareOf = (counts: StageCounts | null, stage: 1 | 4) => {
  if (!counts) return null
  const decided = counts.s.reduce((sum, value) => sum + value, 0)
  return decided > 0 ? (counts.s[stage - 1] / decided) * 100 : null
}

export async function IndexBreakdownSection({ date }: { date: string | null }) {
  let summary
  try {
    summary = await getIndexBreakdownSummary(date)
  } catch (error) {
    console.error('dashboard index breakdown failed:', error)
    return <Notice>日経平均の内訳を読み込めませんでした。</Notice>
  }
  if (summary.status !== 'ok') {
    return <Notice>{summary.status === 'not_ready' ? 'まだ集計がありません（内訳の取り込みを流した後に出ます）。' : 'この日までの日経平均の内訳の集計がありません。'}</Notice>
  }
  const { official, calc, breadth, stage, sources, quality } = summary
  const s1 = shareOf(stage.counts, 1)
  const s4 = shareOf(stage.counts, 4)
  const difference = fixedListDifferenceLine(quality.fixedListDifference)
  return (
    <div className="grid gap-4">
      <div>
        <p className="text-[12px] text-[var(--color-text-secondary)]">{summary.date} の{summary.name}</p>
        {official ? (
          <p className="flex flex-wrap items-baseline gap-x-3 tabular-nums">
            <span className="text-[24px] font-semibold">{official.close.toLocaleString('ja-JP', { minimumFractionDigits: 2 })}</span>
            <span className={`text-[15px] ${tone(official.change)}`}>{yen(official.change)} 円（{pct(official.changePct)}）</span>
          </p>
        ) : <p className="text-[15px] text-[var(--color-text-secondary)]">公式の終値はまだ</p>}
        <p className="mt-1 text-[12px] tabular-nums text-[var(--color-text-secondary)]">
          寄与の合計（このサイトの計算） {yen(calc.sumContribution)} 円
          {calc.diffFromOfficial !== null && <>｜公式との差 {yen(calc.diffFromOfficial)} 円</>}
        </p>
        <p className="mt-1 text-[12px] tabular-nums text-[var(--color-text-secondary)]">
          値上がり {breadth.up}・値下がり {breadth.down}・変わらず {breadth.flat}
          {s1 !== null && s4 !== null && <>｜日足 A のステージ 1 {s1.toFixed(1)}%・ステージ 4 {s4.toFixed(1)}%（差 {yen(s1 - s4, 1)} pt）</>}
        </p>
      </div>
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
        <List title="寄与の大きい銘柄（上げ）" items={summary.topContributors} />
        <List title="寄与の大きい銘柄（下げ）" items={summary.bottomContributors} />
        <List title="業種（60 分類）の上位" items={summary.sectors.top} />
        <List title="業種（60 分類）の下位" items={summary.sectors.bottom} />
      </div>
      <div className="grid gap-1">
        {sources.stale && <Caution>係数が古い見込みです（係数 {sources.factorsAsOf ?? 'なし'}）。</Caution>}
        {difference && <Caution>{difference}</Caution>}
        {quality.noBase > 0 && <Caution>前の日の株価が無い {quality.noBase} 銘柄を外して計算しています（直近 5 営業日のうちは、毎晩計算し直します）。</Caution>}
        {quality.rebuildPendingFrom && <Caution>{quality.rebuildPendingFrom} からの作り直しが残っています。</Caution>}
        {quality.pendingReview !== null && <Caution>係数の一覧が定期見直しの日でもないのに変わりました（要確認、まだ反映していません）。{quality.pendingReview.match(/足す [^、]*、外す [^、]*/)?.[0] ?? ''}</Caution>}
        <p className="text-[11px] tabular-nums text-[var(--color-text-tertiary)]">
          {([['株価', sources.pricesAsOf], ['係数', sources.factorsAsOf], ['構成銘柄', sources.constituentsAsOf], ['6 ステージ', sources.stagesAsOf], ['公式の終値', sources.officialAsOf]] as const)
            .map(([label, value], index) => <span key={label}>{index > 0 && <>・<wbr /></>}<span className="whitespace-nowrap">{label} {value ?? '—'}</span></span>)}
        </p>
        <p className="text-[11px] text-[var(--color-text-tertiary)]">{INDEX_BREAKDOWN_NOTICE.rights}{INDEX_BREAKDOWN_NOTICE.disclaimer}</p>
      </div>
    </div>
  )
}
