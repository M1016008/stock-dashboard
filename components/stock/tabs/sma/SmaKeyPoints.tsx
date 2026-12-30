'use client'

import {
  angleDirectionColor,
  buildMaFieldInsight,
  fmtDeg,
  formatDelta,
  MA_FIELD_THRESHOLD_DEG,
  maAngleSet,
  maFieldInputs,
  PHYSICAL_FORCE_THRESHOLD,
  PHYSICAL_STRONG_PMS,
  physicalToneColor,
  previousMomentumRow,
  scoreTone,
  trendArrow,
  trendText,
  type StageEntry,
} from '@/components/stock/technical-view'
import { buildPhysicalMomentumView } from '@/lib/physical-momentum-view'
import { selectPhysicalMomentumScoreRow } from '@/lib/stock-decision-summary'
import type { SummaryHistory } from '@/lib/stock-summary'
import { KeyPoints, type KeyPoint } from '@/components/stock/tabs/StockTabFrame'
import { listingOf } from '@/components/stock/tabs/chart/ChartKeyPoints'
import { priceVsMaRows } from '@/components/stock/tabs/sma/MaStateRows'
import type { PhysicalMomentumResponse, PhysicalMomentumTimeframeView } from '@/components/stock/tabs/types'
import type { StockTabRead } from '@/components/stock/tabs/useStockTabData'

const TIMEFRAME_NAMES = { D: '日足', '2D': '2日足', W: '週足', M: '月足' } as const

/** 時間軸の整合のまとめ（前の Physical Momentum の見出しの計算）。向き（PFS）と強さ（PMS）は、それぞれ値のある足だけを数える。
 *  向きの値が 4 つの足にそろわない時は「すべての時間軸」と言わない（別の agent の見直し・Codex 12/30） */
function summarizeTimeframeAlignment(views: PhysicalMomentumTimeframeView[]) {
  const forced = views.filter((view) => view.physicalForceScore != null)
  const powered = views.filter((view) => view.physicalMomentumScore != null)
  if (forced.length === 0 && powered.length === 0) return null
  const forceUp = forced.filter((view) => view.physicalForceScore! >= PHYSICAL_FORCE_THRESHOLD).length
  const forceDown = forced.filter((view) => view.physicalForceScore! <= -PHYSICAL_FORCE_THRESHOLD).length
  const strong = powered.filter((view) => view.physicalMomentumScore! >= PHYSICAL_STRONG_PMS).length
  const weak = powered.filter((view) => view.physicalMomentumScore! <= -PHYSICAL_STRONG_PMS).length
  const all = forced.length === Object.keys(TIMEFRAME_NAMES).length ? 'すべての時間軸' : `値のある ${forced.length} つの足${forced.length > 1 ? 'すべて' : ''}`
  const alignment = forced.length === 0
    ? '向き（PFS）の値が無い'
    : forceUp === forced.length
      ? `${all}で上向き`
      : forceDown === forced.length
        ? `${all}で下向き`
        : forceUp > 0 && forceDown > 0
          ? '時間軸で向きが分かれる'
          : forceUp > 0 || forceDown > 0
            ? '一部の時間軸だけに向き'
            : forced.length === Object.keys(TIMEFRAME_NAMES).length ? 'どの時間軸も向きは中立' : `値のある ${forced.length} つの足の向きは中立`
  const missing = (Object.keys(TIMEFRAME_NAMES) as Array<keyof typeof TIMEFRAME_NAMES>)
    .filter((interval) => !forced.some((view) => view.interval === interval) || !powered.some((view) => view.interval === interval))
    .map((interval) => TIMEFRAME_NAMES[interval])
  return { alignment, forceUp, forceDown, strong, weak, forced: forced.length, powered: powered.length, missing }
}

/** 運動状態（日足・20 営業日）。前の Physical Momentum の運動状態の欄の計算 */
function physicalStateFacts(data: PhysicalMomentumResponse) {
  const latest = data.latest
  if (!latest) return null
  const history = data.history ?? []
  const { scoreDate, scoreRow } = selectPhysicalMomentumScoreRow({ latest, history, latestScoredDate: data.latestScoredDate, isScoreFresh: data.isScoreFresh })
  // スコアの行が無い日は結論を作らない。前の日の行を使う時は、その日を要点に書く（Codex 12/30）
  if (!scoreRow) return null
  const view = buildPhysicalMomentumView({
    pms: scoreRow?.physicalMomentumScore,
    pfs: scoreRow?.physicalForceScore,
    pes: scoreRow?.physicalEnergyScore,
    trend: data.trend,
    rank: data.rank,
    total: data.totalRanked,
    fieldLabel: buildMaFieldInsight(latest, previousMomentumRow(data)).label,
  })
  // PMS推移チャートの「20日変化」と同じ取り方(スコアのある行の20本前との差)
  const scored = history.filter((row) => row.physicalMomentumScore != null && Number.isFinite(row.physicalMomentumScore))
  const last = scored.at(-1)?.physicalMomentumScore ?? null
  const before20 = scored.length >= 21 ? scored[scored.length - 21].physicalMomentumScore : null
  const delta20 = last != null && before20 != null ? last - before20 : null
  // 算出窓が違う2つの向き(APIの「直近の向き」と、スコアの20本前との差)が食い違うときは、どちらかを選ばず相反として並べる
  const trendDisagrees = delta20 != null && ((data.trend === 'rising' && delta20 < 0) || (data.trend === 'falling' && delta20 > 0))
  return { view, delta20, trendDisagrees, olderScoreDate: scoreDate !== latest.date ? scoreDate : null }
}

const POSITION_WORDS = { above: 'の上', below: 'の下', equal: 'と同値' } as const
// 要点の負の符号は −（見本 02 と最初の画面の騰落と同じ）。fmtDeg は米国株と共通なので変えない
const deg = (value: number | null) => fmtDeg(value).replace('-', '−')

/** SMA Dynamics の要点 4 つ（⑤ の見本 02 案 A、S4 計画 5-1）。Physical Momentum と同じ 1 回の読みと、最初の画面の 6ステージ・値動きから */
function SmaKeyPoints({
  physicalRead,
  latestStage,
  stageLoading,
  history,
}: {
  physicalRead: StockTabRead<PhysicalMomentumResponse>
  latestStage: StageEntry | null
  stageLoading: boolean
  /** 値動きが N 営業日分しか無い時の理由に使う（最初の画面の 2 年の値動き） */
  history: SummaryHistory | null
}) {
  const data = physicalRead.data
  const latest = data?.latest ?? null
  const waiting = physicalRead.loading ? '読み込み中' : physicalRead.error ? `取得できませんでした（${physicalRead.error}）` : 'PMS の行がまだ無い'
  const field = latest ? buildMaFieldInsight(latest, previousMomentumRow(data)) : null
  const angles = latest ? maAngleSet(latest) : null
  const inputs = angles ? maFieldInputs(angles) : null
  const historyCount = data?.history?.length ?? 0
  const state = data && historyCount >= 20 ? physicalStateFacts(data) : null
  const alignment = summarizeTimeframeAlignment(data?.timeframeViews ?? [])
  const listing = listingOf(history)

  const priceVsMa = priceVsMaRows(latestStage)
  const sides = (['above', 'below', 'equal'] as const).flatMap((position) => {
    const days = priceVsMa.filter((row) => row.position === position).map((row) => row.label.replace('日', ''))
    return days.length > 0 ? [`${days.join('・')}日線${POSITION_WORDS[position]}`] : []
  })
  const priceText = sides.length > 0 ? `終値は ${sides.join('、')}` : `終値の位置は${stageLoading ? '読み込み中' : '未取得'}`

  const items: KeyPoint[] = [
    {
      label: '現在の状態（MA 力場）',
      value: field && <span style={{ color: field.color }}>{field.label}</span>,
      sub: inputs && field && `${inputs.total} 本のうち上向き ${inputs.up}・下向き ${inputs.down}（±${MA_FIELD_THRESHOLD_DEG}° で判定）${field.spreadChangeDeg == null
        ? '' : `・角度幅は前回比 ${deg(field.spreadChangeDeg)}（${field.spreadChangeDeg > 0 ? '広がる' : field.spreadChangeDeg < 0 ? '狭まる' : '変わらず'}）`}`,
      reason: waiting,
    },
    {
      label: 'MA の傾き 5・25・75・200日',
      value: angles && (
        <span className="num">
          {[angles.ma5, angles.ma25, angles.ma75, angles.ma200].map((angle, index) => (
            <span key={index}>{index > 0 && '・'}<span style={{ color: angleDirectionColor(angle) }}>{deg(angle)}</span></span>
          ))}
        </span>
      ),
      sub: `${angles?.ma200 == null ? `200日線はまだ無い${listing ? `（値動きは ${listing.sessions} 営業日分）` : ''}。` : ''}${priceText}`,
      reason: waiting,
    },
    {
      label: '運動状態（日足・20 営業日）',
      value: state && <span style={{ color: physicalToneColor(state.view.tone) }}>{state.view.label}</span>,
      sub: state && data && (
        <>
          {data.rank && data.totalRanked ? `PMS 市場内 ${data.rank.toLocaleString('ja-JP')}／${data.totalRanked.toLocaleString('ja-JP')} 位・` : ''}
          {state.olderScoreDate && `スコアは ${state.olderScoreDate} の値（その後の標準化が済んでいない）・`}
          {`直近の向き ${trendArrow(data.trend)} ${trendText(data.trend)}`}
          {state.delta20 != null && <>{'・20日変化 '}<span className="num" style={{ color: scoreTone(state.delta20) }}>{formatDelta(state.delta20).replace('-', '−')}</span></>}
          {state.trendDisagrees && (
            <span className="ml-1 border border-dashed border-[var(--color-text-secondary)] px-1 text-[11px] font-bold" title="直近の向き(API判定)と20日変化(20本前との差)は算出窓が異なり、向きが食い違っています">相反（窓が異なる）</span>
          )}
        </>
      ),
      reason: latest && historyCount < 20 ? `結論は保留中（PMS の履歴が ${historyCount} 営業日分だけ）` : latest ? 'その日のスコアの行が無い' : waiting,
    },
    {
      label: '時間軸の整合',
      value: alignment?.alignment ?? null,
      sub: alignment && `方向 PFS ▲${alignment.forceUp} ▼${alignment.forceDown}／${alignment.forced}・強さ PMS 強 ${alignment.strong} 弱 ${alignment.weak}／${alignment.powered} つの足${
        alignment.missing.length > 0 ? `（${alignment.missing.join('・')}は値が足りない）` : ''}・週足・月足は暫定（形成途中の足を含む）`,
      reason: data ? '時間軸ごとの値がまだ無い' : waiting,
    },
  ]
  return <KeyPoints items={items} />
}

export { SmaKeyPoints, summarizeTimeframeAlignment, physicalStateFacts }
