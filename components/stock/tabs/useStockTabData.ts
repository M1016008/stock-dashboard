import { useCallback, useEffect, useRef, useState } from 'react'
import {
  buildMaFieldInsight,
  EMPTY_MOMENTUM_SNAPSHOT,
  maAngleSet,
  previousMomentumRow,
  type TechnicalMomentumSnapshot,
} from '@/components/stock/technical-view'
import { selectPhysicalMomentumScoreRow } from '@/lib/stock-decision-summary'
import type { BasicMlResponse, PhysicalMomentumResponse, StockMarginInfo } from '@/components/stock/tabs/types'
import type { StockTabNeed } from '@/components/stock/tabs/stock-tabs'

interface StockTabNeedData {
  physical: PhysicalMomentumResponse
  similars: BasicMlResponse
  margin: StockMarginInfo | null
}
type StockTabLoad = <K extends StockTabNeed>(need: K) => Promise<StockTabNeedData[K]>
type StockTabRead<T> = { loading: boolean; data: T | null; error: string }

/** 共通の読み込みの URL。今の部品が読んでいたのと同じ形（Physical Momentum の limit 260・類似の limit 6・信用残） */
function stockTabDataUrl(need: StockTabNeed, ticker: string, analysisDate: string | null): string {
  const date = analysisDate ? `&date=${encodeURIComponent(analysisDate)}` : ''
  if (need === 'physical') return `/api/physical-momentum/${encodeURIComponent(ticker)}?market=JP&limit=260${date}`
  if (need === 'similars') {
    const params = new URLSearchParams({ ticker: ticker.replace(/\.T$/i, ''), limit: '6' })
    if (analysisDate) {
      params.set('date', analysisDate)
      params.set('fallback', '1')
    }
    return `/api/ml/current-similars?${params.toString()}`
  }
  return `/api/stock-margin/${encodeURIComponent(ticker)}`
}

/**
 * タブが使う共通の API を、銘柄と日付ごとに 1 回だけ読む。読むのはタブの部品が要った時（タブの欄が画面に入って部品を描いた後）。
 * 失敗した読みは覚えず、次にタブを開いた時に読み直す（今の部品と同じ）
 */
function useStockTabData(ticker: string, analysisDate: string | null): StockTabLoad {
  const cache = useRef(new Map<string, Promise<unknown>>())
  return useCallback(<K extends StockTabNeed>(need: K) => {
    const url = stockTabDataUrl(need, ticker, analysisDate)
    let request = cache.current.get(url)
    if (!request) {
      request = fetch(url, { cache: 'no-store' })
        // 信用残が無い（404）は null。ほかの失敗（500・503 など）は覚えず、次に開いた時に読み直す（Codex S4a 1 周目）
        .then((res) => res.ok ? res.json() : need === 'margin' && res.status === 404 ? null : Promise.reject(new Error(`HTTP ${res.status}`)))
      request.catch(() => cache.current.delete(url))
      cache.current.set(url, request)
    }
    return request as Promise<StockTabNeedData[K]>
  }, [analysisDate, ticker])
}

/** 共通の読み込みを部品の中で待つ。失敗は null と文 */
function useStockTabRead<K extends StockTabNeed>(load: StockTabLoad, need: K): StockTabRead<StockTabNeedData[K]> {
  const [state, setState] = useState<StockTabRead<StockTabNeedData[K]>>({ loading: true, data: null, error: '' })
  useEffect(() => {
    let cancelled = false
    setState({ loading: true, data: null, error: '' })
    load(need).then(
      (data) => { if (!cancelled) setState({ loading: false, data, error: '' }) },
      (error: Error) => { if (!cancelled) setState({ loading: false, data: null, error: error.message }) },
    )
    return () => { cancelled = true }
  }, [load, need])
  return state
}

/** 2年足のタブの TechnicalChartSnapshot に渡す運動量（今は Physical Momentum の欄から受けていた値と同じ） */
function momentumSnapshotFromRead(read: StockTabRead<PhysicalMomentumResponse>): TechnicalMomentumSnapshot {
  if (read.loading) return { ...EMPTY_MOMENTUM_SNAPSHOT, status: 'loading', message: null }
  if (!read.data) return { ...EMPTY_MOMENTUM_SNAPSHOT, status: 'error', message: read.error }
  return technicalMomentumSnapshotFromResponse(read.data)
}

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

export { technicalMomentumSnapshotFromResponse, stockTabDataUrl, useStockTabData, useStockTabRead, momentumSnapshotFromRead }
export type { StockTabLoad, StockTabNeedData, StockTabRead }
