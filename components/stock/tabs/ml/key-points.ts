import { formatShortTermStrength } from '@/lib/short-term-check'
import type { KeyPoint } from '@/components/stock/tabs/StockTabFrame'
import type { ShortTermView } from '@/components/stock/tabs/ml/ShortTermCheck'
import type { StockMlSummary } from '@/components/stock/StockMlInsights'
import type { SimilarityComparisonSummary } from '@/components/stock/SimilarityComparisonDetail'
import type { HistoricalAnalogSummary } from '@/components/stock/HistoricalAnalogExplorer'

// ML予測・類似局面の要点の作り方（値は部品が読んだもの。純な関数なので試験は描くだけで確かめる）

/** 的中率・基準率・Lift（ml_physics_status_evaluations）を出さない理由（オーナー 12/30）。観察プランとシナリオの要点で同じ文。「信頼」「統計」の印も同じ表から作る */
const HIT_RATE_HIDDEN_REASON = '学習と同じ期間の行で数えた値なので、別の期間で測り直すまで出さない'

/** 近い銘柄が無いときの今の部品の文 */
const NO_SIMILARS = '該当する銘柄はありません(特徴量が未生成、または十分に近いMA形状がないため)'

/** ML予測の要点 4 つ（S4 計画 5-3）。次の 6 ステージは S5 まで、観察プランの的中率などは測り直すまで「—」と理由 */
function mlKeyPoints(shortTerm: ShortTermView, ml: StockMlSummary | null): KeyPoint[] {
  const similar: KeyPoint = { label: '値動きの近い銘柄', value: null }
  if (!ml) similar.reason = '読み込み中'
  else if (ml.unavailable) similar.reason = ml.unavailable
  else if (!ml.reading) similar.reason = NO_SIMILARS
  else {
    similar.value = ml.reading
    const top = ml.topSimilarity == null ? '' : `・最高 ${Math.round(ml.topSimilarity * 100)}%`
    similar.sub = `上昇寄り ${ml.up}・下落寄り ${ml.down}・参考類似 ${ml.reference}（類似候補 ${ml.similarCount} 件${top}）`
  }
  return [
    { label: '次の 6 ステージ', value: null, reason: '次の 6 ステージの見込みは準備中' },
    shortTerm.combinedLoading || shortTerm.noInputs
      ? { label: '短期チェック', value: null, reason: shortTerm.combinedLoading ? '読み込み中' : '6ステージ・Physical Momentum・近い銘柄の値をどれも読めなかった' }
      : {
        label: '短期チェック',
        value: shortTerm.decision.label,
        sub: `${formatShortTermStrength(shortTerm.decision.label, shortTerm.decision.score)}・決まりの点（学習したモデルではない）`,
      },
    similar,
    { label: '観察プランの的中率・基準率・Lift', value: null, reason: `${HIT_RATE_HIDDEN_REASON}（「信頼」「統計」の印も同じ）` },
  ]
}

const NO_SECTOR_VALUES = '比べる業種の値が無い'

/** 類似局面の要点 4 つ（S4 計画 5-4）。数は下の 2 つの部品が読んだ値で、部品からは外した */
function similarKeyPoints(peer: SimilarityComparisonSummary | null, analog: HistoricalAnalogSummary | null): KeyPoint[] {
  // 読み直し中・失敗の間は、部品に残った前の日の数を出さない（Codex・見直し 12/30）
  const peerReason = !peer || peer.loading ? '読み込み中' : peer.error ? peer.error : NO_SECTOR_VALUES
  const fresh = peer && !peer.loading && !peer.error ? peer : null
  const position = fresh?.position && fresh.position.total > 0 ? fresh.position : null
  const coverage = fresh?.coverage && fresh.coverage.sectorPeers > 0 ? fresh.coverage : null
  const result = analog?.summary && !analog.loading ? analog.summary : null
  const analogReason = !analog?.started
    ? '検索すると出る（下の「過去の近い局面を検索」）'
    : analog.loading ? '読み込み中' : analog.error || '過去の近い局面を検索できませんでした。'
  return [
    position
      ? { label: '33業種の分布と比べた位置', value: `P75 超 ${position.above}・P25 未満 ${position.below}`, sub: `業種並み ${position.typical}・比較できた ${position.total} 指標` }
      : { label: '33業種の分布と比べた位置', value: null, reason: peerReason },
    coverage
      ? {
        label: '比べた母集団',
        value: `${coverage.sectorPeers} 社`,
        sub: `33業種 ${peer?.sectorName ?? '分類なし'}・指標の充足 ${coverage.metricPercent.toFixed(0)}%・類似候補 ${coverage.candidates} 件`,
      }
      : { label: '比べた母集団', value: null, reason: peerReason },
    result
      ? {
        label: '過去の近い局面',
        value: `${result.matchCount} 件`,
        sub: result.matchCount > 0 ? `同一銘柄 ${result.sameTickerCount}・他銘柄 ${result.otherTickerCount}` : '指定条件に合う過去の近い局面は見つかりませんでした',
      }
      : { label: '過去の近い局面', value: null, reason: analogReason },
    result && result.medianSimilarity != null
      ? { label: '類似度の中央値', value: `${Math.round(result.medianSimilarity * 100)}%`, sub: `${result.matchCount} 件の真ん中` }
      : { label: '類似度の中央値', value: null, reason: result ? '該当が無い' : analogReason },
  ]
}

export { HIT_RATE_HIDDEN_REASON, mlKeyPoints, similarKeyPoints }
