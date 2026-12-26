// ホームの区切り「6ステージの分布」（サーバー側）。stage_distribution_daily を読み、画面は StageDistributionView。
// 表がまだ無い（配置の後、過去分を流すまで）・読めないときは、区切りの中に短い文だけを出し、ほかの区切りは止めない。

import { getStageDistributionSnapshot, type StageDistributionNotReadyReason } from '@/lib/server/stage-distribution'
import { StageDistributionView } from '@/components/dashboard/StageDistributionView'

const NOT_READY_TEXT: Record<StageDistributionNotReadyReason, string> = {
  no_table: 'まだ集計がありません（過去分の集計を流した後に出ます）。',
  backfill_pending: 'まだ集計がありません（過去分の集計が終わった後に出ます）。',
  basis_mismatch: '数え方が変わったので、過去分の集計を作り直すまで出していません。',
  incomplete: '集計の一部が欠けているので出していません。',
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="border-y border-[var(--color-border-soft)] py-4 text-[12px] text-[var(--color-text-secondary)]">{children}</p>
}

export async function StageDistributionSection({
  date,
  expectedDate,
  universeLabel,
}: {
  /** 過去日表示の日。null なら最新 */
  date: string | null
  expectedDate: string | null
  universeLabel: string | null
}) {
  let snapshot
  try {
    snapshot = await getStageDistributionSnapshot({ market: 'JP', date })
  } catch (error) {
    console.error('dashboard stage distribution failed:', error)
    return <Notice>6ステージの分布を読み込めませんでした。</Notice>
  }
  if (snapshot.status === 'not_ready') return <Notice>{NOT_READY_TEXT[snapshot.reason]}</Notice>
  if (snapshot.status === 'no_data') return <Notice>この日までの6ステージの分布の集計がありません。</Notice>
  return (
    <StageDistributionView
      data={{ date: snapshot.date, previousDayDate: snapshot.previousDayDate, previousWeekDate: snapshot.previousWeekDate, axes: snapshot.axes }}
      expectedDate={expectedDate}
      universeLabel={universeLabel}
    />
  )
}
