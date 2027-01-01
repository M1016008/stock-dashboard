// components/market/MarketStageAxes.tsx
// 6 ステージの内訳の帯（1〜6、チップの地の色）。「今日の市場」の箱（MarketHero）と米国株の欄が使う。サーバーで描く。
// 6 本の線の表は M3 で箱の ②（daily_snapshots から数える）に替えた。

import { MARKET_HERO_BAND_LABEL_MIN_SHARE } from '@/lib/market-hero'
import { formatShare } from '@/lib/market-page'
import { STAGE_LABELS } from '@/lib/hex-stage'
import { cn } from '@/lib/util/cn'

const MUTED = 'text-[11px] text-[var(--color-text-tertiary)]'
/**
 * 内訳の帯（1〜6、チップの地の色）。割合が 0 のステージは幅 0 で、凡例には残す。
 * 狭い所（15% 未満）は帯の中に書かない（390 で「2：9%」が切れた。オーナー 1/1）。legend=false は下に表を出すとき
 */
export function MarketStageBand({ stages, label, legend = true }: { stages: readonly number[]; label: string; legend?: boolean }) {
  const total = stages.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return null
  return (
    <div className="flex flex-col gap-1">
      <div className="flex h-[18px] w-full overflow-hidden rounded-[3px]" role="img" aria-label={`${label}の内訳`}>
        {stages.map((count, index) => {
          const stage = index + 1
          const share = count / total
          return (
            <div
              key={stage}
              title={`${stage} ${STAGE_LABELS[stage]} ${formatShare(share)}`}
              className="flex items-center justify-center overflow-hidden text-[10.5px] tabular-nums"
              style={{ width: `${share * 100}%`, background: `var(--color-stage-${stage}-bg)`, color: `var(--color-stage-${stage}-text)` }}
            >
              {share >= MARKET_HERO_BAND_LABEL_MIN_SHARE ? `${stage}　${(share * 100).toFixed(0)}%` : ''}
            </div>
          )
        })}
      </div>
      {legend && (
        <div className={cn(MUTED, 'flex flex-wrap gap-x-3')}>
          {stages.map((count, index) => (
            <span key={index} className="tabular-nums">{index + 1} {STAGE_LABELS[index + 1]} {formatShare(count / total)}</span>
          ))}
        </div>
      )}
    </div>
  )
}
