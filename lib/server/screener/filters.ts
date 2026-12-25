import type { Timescale } from '@/lib/queries/hex'

/** The six stage axes, in the order of the 6-digit stage code. Same query names on every market. */
export const STAGE_AXES: readonly Timescale[] = ['daily_a', 'daily_b', 'weekly_a', 'weekly_b', 'monthly_a', 'monthly_b']

export type StageAxisFilter = Partial<Record<Timescale, number[]>>

/** `daily_a=1,2&weekly_a=3`: each axis takes stages 1–6, comma separated. OR within an axis, AND across axes. */
export function parseStageAxisFilter(searchParams: URLSearchParams): StageAxisFilter {
  const result: StageAxisFilter = {}
  for (const axis of STAGE_AXES) {
    const values = (searchParams.get(axis) ?? '')
      .split(',')
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isInteger(value) && value >= 1 && value <= 6)
    if (values.length > 0) result[axis] = Array.from(new Set(values)).sort()
  }
  return result
}

export function matchesStageAxisFilter(stageOf: (axis: Timescale) => number | null, filter: StageAxisFilter): boolean {
  return STAGE_AXES.every((axis) => {
    const allowed = filter[axis]
    if (!allowed?.length) return true
    const stage = stageOf(axis)
    return stage != null && allowed.includes(stage)
  })
}
