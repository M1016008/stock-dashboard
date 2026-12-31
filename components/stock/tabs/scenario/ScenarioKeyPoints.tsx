'use client'

import { KeyPoints, type KeyPoint } from '@/components/stock/tabs/StockTabFrame'
import { HIT_RATE_HIDDEN_REASON } from '@/components/stock/tabs/ml/key-points'

// シナリオの要点の表示だけ。読み込みと書き込みは StockDetailClient の ScenarioTabBody が置く部品のまま（S4 計画 3 章）

type ScenarioDirectionKey = 'up' | 'down' | 'range'

/** シナリオの図の部品が渡す、選んだ期間の方向の割合と検証日 */
interface ScenarioDirectionPoint {
  periodLabel: string
  status: 'loading' | 'error' | 'empty' | 'ready'
  message: string | null
  primary: ScenarioDirectionKey | 'mixed' | null
  totals: Record<ScenarioDirectionKey, number> | null
  calibrationDate: string | null
}

interface ScenarioKeyPointsProps {
  direction: ScenarioDirectionPoint | null
  /** 過去の上昇・下落局面の数。読み込み中は null */
  moves: { up: number; down: number } | null
  /** シナリオメモの数と読めなかった時の文。まだ渡されていない時は null */
  memos: { loading: boolean; count: number; error: string } | null
}

const DIRECTION_WORDS: Record<ScenarioDirectionKey, string> = { up: '上昇', range: '横ばい', down: '下落' }

/** シナリオの要点 4 つ（S4 計画 5-8・オーナー B5）。過去検証（保存値）は測り直すまで「—」と理由・検証日 */
function scenarioKeyPoints({ direction, moves, memos }: ScenarioKeyPointsProps): KeyPoint[] {
  const directionLabel = direction ? `方向（下で選んだ期間：${direction.periodLabel}）` : '方向（下で選んだ期間）'
  const totals = direction?.status === 'ready' ? direction.totals : null
  const share = (key: ScenarioDirectionKey) => `${DIRECTION_WORDS[key]} ${Math.round(totals?.[key] ?? 0)}%`
  const leader = direction?.primary && direction.primary !== 'mixed' ? direction.primary : null
  const calibrationDate = direction?.calibrationDate ? `。検証 ${direction.calibrationDate}` : ''
  return [
    totals
      ? {
        label: directionLabel,
        value: leader ? share(leader) : '方向は拮抗',
        // 数はシナリオの相対ウェイトの合計で、起きる確率ではない（前の方向の欄の説明。Codex 12/30）
        sub: [...(['up', 'range', 'down'] as const).filter((key) => key !== leader).map(share), '方向ごとの相対ウェイト（起きる確率ではない）', '測り直す前の値も使った計算'].join('・'),
      }
      : { label: directionLabel, value: null, reason: !direction || direction.status === 'loading' ? '読み込み中' : direction.message ?? '' },
    {
      label: '過去検証（保存値）',
      value: null,
      reason: `${HIT_RATE_HIDDEN_REASON}（的中率・基準率・Lift・平均最大上昇・平均最大下落${calibrationDate}）`,
    },
    moves
      // 数は下の一覧（大きい順に最大 8 件、下落から並ぶ）の数で、本当の件数ではない（見直し 12/30）
      ? { label: '過去の上昇・下落局面', value: moves.up + moves.down === 0 ? '0 件' : `一覧 ${moves.up + moves.down} 件`, sub: `上昇 ${moves.up}・下落 ${moves.down}（大きい順に最大 8 件）・この銘柄の過去の事実` }
      : { label: '過去の上昇・下落局面', value: null, reason: '読み込み中' },
    !memos || memos.loading || (memos.error && memos.count === 0)
      ? { label: 'シナリオメモ', value: null, reason: memos?.error && !memos.loading ? `シナリオメモを読めませんでした（${memos.error}）` : '読み込み中' }
      : { label: 'シナリオメモ', value: `${memos.count} 件`, sub: '自分のメモ（DB に保存、端末をまたいで残る）' },
  ]
}

function ScenarioKeyPoints(props: ScenarioKeyPointsProps) {
  return <KeyPoints items={scenarioKeyPoints(props)} />
}

export { ScenarioKeyPoints, scenarioKeyPoints }
export type { ScenarioKeyPointsProps }
