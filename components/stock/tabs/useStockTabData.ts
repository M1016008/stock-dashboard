import {
  buildMaFieldInsight,
  EMPTY_MOMENTUM_SNAPSHOT,
  maAngleSet,
  previousMomentumRow,
  type TechnicalMomentumSnapshot,
} from '@/components/stock/technical-view'
import { selectPhysicalMomentumScoreRow } from '@/lib/stock-decision-summary'
import type { PhysicalMomentumResponse } from '@/components/stock/tabs/types'
function technicalMomentumSnapshotFromResponse(payload: PhysicalMomentumResponse): TechnicalMomentumSnapshot {
  const latest = payload.latest
  if (!latest) {
    return {
      ...EMPTY_MOMENTUM_SNAPSHOT,
      status: 'missing',
      isScoreFresh: payload.isScoreFresh ?? false,
      message: 'PMS/PFS/PESは未計算です',
    }
  }
  const field = buildMaFieldInsight(latest, previousMomentumRow(payload))
  const { scoreDate, scoreRow } = selectPhysicalMomentumScoreRow({
    latest,
    history: payload.history,
    latestScoredDate: payload.latestScoredDate,
    isScoreFresh: payload.isScoreFresh,
  })
  return {
    status: 'available',
    scoreDate,
    maDate: latest.date,
    pms: scoreRow?.physicalMomentumScore ?? null,
    pfs: scoreRow?.physicalForceScore ?? null,
    pes: scoreRow?.physicalEnergyScore ?? null,
    isScoreFresh: payload.isScoreFresh ?? (scoreDate === latest.date),
    maStructure: field.label,
    maDescription: field.description,
    maColor: field.color,
    maAngles: maAngleSet(latest),
    maSpreadDeg: field.spreadDeg,
    maSpreadChangeDeg: field.spreadChangeDeg,
    message: scoreDate && !scoreRow ? 'PMS/PFS/PESのスコア行を確認できません' : null,
  }
}

export { technicalMomentumSnapshotFromResponse }
