'use client'

import type { ReactNode } from 'react'
import {
  fmtPct,
  MA_FIELD_THRESHOLD_DEG,
  maFieldChangeConditions,
  maFieldInputs,
  type TechnicalMomentumSnapshot,
} from '@/components/stock/technical-view'
import type { StockQuote } from '@/types/stock'
import { SheetRow } from '@/components/stock/tabs/shared'

function TechnicalSnapshotGuide({ momentum }: { momentum: TechnicalMomentumSnapshot }) {
  const inputs = momentum.maAngles ? maFieldInputs(momentum.maAngles) : null
  const conditions = momentum.status === 'available' && momentum.maStructure && inputs
    ? maFieldChangeConditions(momentum.maStructure, inputs)
    : []
  const t = MA_FIELD_THRESHOLD_DEG
  const items: Array<{ term: string; body: ReactNode }> = [
    {
      term: 'MA力場(現在の状態)',
      body: (
        <>
          4本のMA(5・25・75・200)の角度だけで決まります。短期平均(5・25MA)と長期平均(75・200MA)が±{t}°を超えて同じ向きにそろい、同じ向きが3本以上で「上/下方向へ力が拡散」です。
          {conditions.length > 0 && (
            <ul className="m-0 mt-1 list-disc pl-4">
              {conditions.map((condition) => <li key={condition}>{condition}</li>)}
            </ul>
          )}
        </>
      ),
    },
    {
      term: '逆向きと矢印',
      body: `逆向きは、上向き・下向きの本数が多い側と反対に±${t}°を超えて傾くMAです(同数なら付けません)。セルの語(上向き・横ばいなど)は表示用の別基準(±1.2°で横ばい、±3°で強)なので、本数と一致しない場合があります。矢印は20営業日前のMAからの変化率をもとにした角度で、チャート上の見た目の傾きとは異なります。`,
    },
    {
      term: '6ステージ',
      body: 'S1=短>中>長(安定上昇期)、S2=中>短>長、S3=中>長>短、S4=長>中>短(安定下降期)、S5=長>短>中、S6=短>長>中。使うMAは 日A 5/25/75、日B 75/150/300、週A 5/13/25、週B 25/50/100、月A 3/5/10、月B 10/20/25。',
    },
    {
      term: '3スコア',
      body: 'PMS(総合の強さ)は値動きの速度・加速度・勢い・力・MA角度平均・熱量の6要素、PFS(足元の力の向き)は力と加速度、PES(値動きの熱量)は熱量と勢いを、それぞれ市場全体の平均からの差(標準偏差単位)で平均したものです。バーは±2.5で頭打ちになります。',
    },
    {
      term: '2つの観測の関係',
      body: 'PESは方向を持たない活動量なので、平常圏や低めでもMAが上向きになることがあります。PMSにはMA角度平均が6要素の1つとして含まれるため、MAの傾きと完全に独立ではありません。PFS・PESはMAを含みません。',
    },
    {
      term: '時間軸・算出窓の違い',
      body: '日足のPMS/PFS/PESは市場全体との比較、2日足・週足・月足は銘柄自身の時間軸内の比較で、行どうしの数値は直接比べません。「直近の向き」はAPIの判定、「20日変化」はPMSの20本前との差、PMS推移の「直近方向」は20日変化(なければ60日・全期間)が±0.35を超えるかで決まるため、算出窓が異なり向きが食い違うことがあります。チャート下の要約はその足自体の値動き・MAで、MAの傾きブロックとは別の指標です。',
    },
    {
      term: 'Stageの色と遷移',
      body: 'Stageの色は種別を区別する色で、上昇・下落の赤・青とは別です。Stageが切り替わっても良し悪しは示しません(矢印→に赤・青は使いません)。',
    },
  ]
  return (
    <details className="rounded-[var(--radius-card)] border border-[var(--color-border-default)] bg-white">
      <summary className="flex min-h-11 cursor-pointer select-none items-center gap-2 px-3 text-[12px] font-bold text-[var(--color-text-secondary)] sm:min-h-9">
        <svg
          aria-hidden="true"
          viewBox="0 0 8 8"
          className="h-2 w-2 shrink-0 text-[var(--color-text-tertiary)] transition-transform [details[open]_&]:rotate-90"
          fill="currentColor"
        >
          <path d="M1.5 0.5 6.5 4 1.5 7.5z" />
        </svg>
        指標の見方
        <span className="text-[11px] font-medium text-[var(--color-text-tertiary)]">MA力場・ステージ・3スコア・算出窓</span>
      </summary>
      <dl className="m-0 grid gap-x-6 gap-y-3 border-t border-[var(--color-border-soft)] px-3 py-3 md:grid-cols-2">
        {items.map(({ term, body }) => (
          <div key={term} className="min-w-0">
            <dt className="text-[12px] font-bold text-[var(--color-text-primary)]">{term}</dt>
            <dd className="m-0 mt-0.5 text-[11px] font-medium leading-5 text-[var(--color-text-secondary)]">{body}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

/** 二次レイヤーの値。ラベルを上、数値(mono/tabular)を下に置き、列で比べる */
function LedgerItem({ label, value, detail, color }: { label: string; value: string; detail?: string; color?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium text-[var(--color-text-tertiary)]">{label}</dt>
      <dd className="m-0 font-mono text-[13px] font-semibold tabular-nums" style={{ color: color ?? 'var(--color-text-primary)' }}>
        <span className="whitespace-nowrap">{value}</span>
        {detail && <span className="block text-[10px] font-medium text-[var(--color-text-tertiary)]">{detail}</span>}
      </dd>
    </div>
  )
}

/** 2年足の「52週の位置」「市場データ」（MACD・30日平均出来高）。今の概要の判断シートの行（S4b で要点へ移す） */
function ChartMarketRows({ quote }: { quote: StockQuote | null }) {
  const technicals = quote?.technicals
  const macd = technicals?.macd
  const averageVolumeLabel = technicals?.averageVolumeObservationCount &&
    technicals.averageVolumeObservationCount < 30
    ? `${technicals.averageVolumeObservationCount}日平均出来高`
    : '30日平均出来高'
  const macdValue = macd?.relation === 'golden'
    ? 'ゴールデンクロス側'
    : macd?.relation === 'dead'
      ? 'デッドクロス側'
      : macd?.relation === 'neutral'
        ? '中立'
        : '---'
  const macdDetail = macd?.lastCrossDate
    ? `直近${macd.lastCrossType === 'golden' ? 'GC' : 'DC'} ${macd.lastCrossDate}`
    : macd
      ? `MACD ${macd.value.toFixed(2)} / Signal ${macd.signal.toFixed(2)}`
      : '日足データ不足'
  const highDistance = quote?.price != null && quote.fiftyTwoWeekHigh != null && quote.fiftyTwoWeekHigh > 0
    ? ((quote.price / quote.fiftyTwoWeekHigh) - 1) * 100
    : null
  const lowDistance = quote?.price != null && quote.fiftyTwoWeekLow != null && quote.fiftyTwoWeekLow > 0
    ? ((quote.price / quote.fiftyTwoWeekLow) - 1) * 100
    : null
  const rangePosition = quote?.price != null && quote.fiftyTwoWeekHigh != null && quote.fiftyTwoWeekLow != null &&
    quote.fiftyTwoWeekHigh > quote.fiftyTwoWeekLow
    ? Math.min(100, Math.max(0, ((quote.price - quote.fiftyTwoWeekLow) / (quote.fiftyTwoWeekHigh - quote.fiftyTwoWeekLow)) * 100))
    : null
  const items = [
    {
      label: averageVolumeLabel,
      value: technicals?.averageVolume30 != null
        ? `${Math.round(technicals.averageVolume30).toLocaleString('ja-JP')} 株`
        : '---',
      detail: technicals?.asOfDate ? `基準 ${technicals.asOfDate}` : undefined,
    },
    {
      label: 'MACD (12・26・9)',
      value: macdValue,
      detail: macdDetail,
      color: macd?.relation === 'golden'
        ? 'var(--color-market-red)'
        : macd?.relation === 'dead'
          ? 'var(--color-market-blue)'
          : 'var(--text-primary)',
    },
  ]
  // 52週の高値・安値は判断シートの「52週の位置」行で、位置バー・高値比・安値比と一緒に1回だけ表示する
  const fiftyTwoWeekHighText = quote?.fiftyTwoWeekHigh != null ? `¥${quote.fiftyTwoWeekHigh.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}` : '---'
  const fiftyTwoWeekLowText = quote?.fiftyTwoWeekLow != null ? `¥${quote.fiftyTwoWeekLow.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}` : '---'

  return (
    <div className="card" style={{ padding: '12px' }}>
      <div className="@container min-w-0">
        <SheetRow label="52週の位置" note="高値・安値レンジ">
          {quote?.fiftyTwoWeekHigh == null && quote?.fiftyTwoWeekLow == null ? (
            <p className="m-0 text-[11px] font-medium text-[var(--color-text-tertiary)]">---</p>
          ) : (
            <div className="max-w-[720px]">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[11px] font-medium text-[var(--color-text-tertiary)]">
                <span>安値 <b className="font-mono text-[13px] font-semibold tabular-nums text-[var(--color-text-primary)]">{fiftyTwoWeekLowText}</b></span>
                {rangePosition != null && (
                  <span>レンジ内の位置 <b className="font-mono text-[15px] font-black tabular-nums text-[var(--color-text-primary)]">{rangePosition.toFixed(0)}%</b></span>
                )}
                <span>高値 <b className="font-mono text-[13px] font-semibold tabular-nums text-[var(--color-text-primary)]">{fiftyTwoWeekHighText}</b></span>
              </div>
              {rangePosition != null && quote?.fiftyTwoWeekLow != null && quote.fiftyTwoWeekHigh != null && (
                <span
                  className="relative mt-1.5 block h-3"
                  role="img"
                  aria-label={`52週安値${quote.fiftyTwoWeekLow}円から高値${quote.fiftyTwoWeekHigh}円の間での現在価格の位置 ${rangePosition.toFixed(0)}%`}
                >
                  <span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 bg-[var(--color-surface-subtle)] ring-1 ring-[var(--color-border-soft)]" />
                  <span className="absolute top-0 h-3 w-[3px] -translate-x-1/2 bg-[var(--color-brand-900)]" style={{ left: `${rangePosition}%` }} />
                </span>
              )}
              <div className="mt-1 flex flex-wrap justify-between gap-x-4 font-mono text-[11px] font-medium tabular-nums text-[var(--color-text-tertiary)]">
                <span>安値比 {lowDistance == null ? '---' : fmtPct(lowDistance)}</span>
                <span>高値比 {highDistance == null ? '---' : fmtPct(highDistance)}</span>
              </div>
            </div>
          )}
        </SheetRow>

        <SheetRow label="市場データ">
          <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-2.5 @[46rem]:grid-cols-4">
            {items.map(({ label, value, detail, color }) => (
              <LedgerItem key={label} label={label} value={value} detail={detail} color={color} />
            ))}
          </dl>
        </SheetRow>
      </div>
    </div>
  )
}

export { TechnicalSnapshotGuide, LedgerItem, ChartMarketRows }
