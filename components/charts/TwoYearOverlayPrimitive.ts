import type {
  AutoscaleInfo,
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Logical,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts'
import { twoYearRangeAutoscale, type TwoYearOverlayBox } from '@/lib/two-year-overlay'

interface MediaScope {
  context: CanvasRenderingContext2D
  mediaSize: { width: number; height: number }
}
type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0]

export interface TwoYearOverlayOptions {
  mode: 'two-year' | 'overlay'
  /** 箱ごとに高値・安値の範囲を薄い破線の枠で出す */
  showRange: boolean
}

const UP = '198, 40, 40'
const DOWN = '21, 101, 192'
const MUTED = '148, 163, 184'
const FORMING_BORDER = '#d97706'

/**
 * 2 年足の箱・ひげをローソク足の後ろ（zOrder bottom）に描く。描く所はチャートの枠の中だけ
 * （価格・時間の目盛りにははみ出さない）。計算の値は使わず、渡された箱を描くだけ。
 */
export class TwoYearOverlayPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null
  private series: ISeriesApi<SeriesType> | null = null
  private requestUpdate: (() => void) | null = null
  private readonly view: IPrimitivePaneView

  constructor(private boxes: readonly TwoYearOverlayBox[], private options: TwoYearOverlayOptions) {
    this.view = {
      zOrder: () => 'bottom',
      renderer: () => ({ draw: (target: DrawTarget) => this.draw(target) }),
    }
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart
    this.series = param.series
    this.requestUpdate = param.requestUpdate
  }

  detached(): void {
    this.chart = null
    this.series = null
    this.requestUpdate = null
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view]
  }

  /**
   * 高値・安値の枠を入れているときだけ、見えている足の範囲にかかる箱の高値・安値を価格の軸に入れる
   * （軸が広がる）。枠が切なら何も足さない（今の自動の範囲のまま）。
   */
  autoscaleInfo(startTimePoint: Logical, endTimePoint: Logical): AutoscaleInfo | null {
    if (!this.options.showRange) return null
    return twoYearRangeAutoscale(this.boxes, startTimePoint, endTimePoint)
  }

  setOptions(options: Partial<TwoYearOverlayOptions>): void {
    this.options = { ...this.options, ...options }
    this.requestUpdate?.()
  }

  private draw(target: DrawTarget): void {
    const chart = this.chart
    const series = this.series
    if (!chart || !series) return
    const timeScale = chart.timeScale()
    const twoYear = this.options.mode === 'two-year'
    // logicalToCoordinate は半端な番号（箱の端 = 足の境目）を返さないので、足 0 と 1 の位置から直線で求める
    const origin = timeScale.logicalToCoordinate(0 as Logical)
    const next = timeScale.logicalToCoordinate(1 as Logical)
    if (origin === null || next === null) return
    const toX = (logical: number) => origin + logical * (next - origin)
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }: MediaScope) => {
      for (const box of this.boxes) {
        const x0 = toX(box.fromLogical)
        const x1 = toX(box.toLogical)
        const xm = toX(box.midLogical)
        const yOpen = series.priceToCoordinate(box.open)
        const yClose = series.priceToCoordinate(box.close)
        const yHigh = series.priceToCoordinate(box.high)
        const yLow = series.priceToCoordinate(box.low)
        if (yOpen === null || yClose === null || yHigh === null || yLow === null) continue
        if (x1 < 0 || x0 > mediaSize.width) continue
        const rgb = box.status === 'incomplete' ? MUTED : box.rising ? UP : DOWN
        const border = box.status === 'forming' && twoYear ? FORMING_BORDER : `rgba(${rgb}, ${twoYear ? 0.95 : 0.6})`
        const top = Math.min(yOpen, yClose)
        const bodyHeight = Math.max(1, Math.abs(yOpen - yClose))
        ctx.lineWidth = 1
        ctx.setLineDash([])
        ctx.fillStyle = `rgba(${rgb}, ${box.status === 'incomplete' ? 0.38 : twoYear ? 0.8 : 0.16})`
        ctx.fillRect(x0, top, x1 - x0, bodyHeight)
        ctx.strokeStyle = border
        ctx.strokeRect(x0 + 0.5, top + 0.5, Math.max(0, x1 - x0 - 1), Math.max(0, bodyHeight - 1))
        ctx.beginPath()
        ctx.moveTo(Math.round(xm) + 0.5, yHigh)
        ctx.lineTo(Math.round(xm) + 0.5, yLow)
        ctx.stroke()
        if (this.options.showRange) {
          ctx.setLineDash([4, 3])
          ctx.strokeStyle = `rgba(${rgb}, 0.45)`
          ctx.strokeRect(x0 + 0.5, yHigh + 0.5, Math.max(0, x1 - x0 - 1), Math.max(0, yLow - yHigh - 1))
        }
        if (!twoYear) {
          ctx.font = '11px sans-serif'
          ctx.fillStyle = `rgba(${rgb}, 0.9)`
          // 箱の中に収まるときだけ出す（左にはみ出した箱どうしで字が重ならないように）
          const labelX = Math.max(4, x0 + 4)
          if (labelX + ctx.measureText(box.label).width + 4 <= Math.min(x1, mediaSize.width)) ctx.fillText(box.label, labelX, 14)
        }
      }
    })
  }
}
