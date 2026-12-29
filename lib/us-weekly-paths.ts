// lib/us-weekly-paths.ts
//
// The places the US weekly foundation (scripts/ensure-us-adjusted-foundation.ts) works on, from its settings. With no settings
// (env {}), these are the production places: the practice entry and the validate compare against them (report-15 13-3), so the
// production places are not written out a second time.
import path from 'node:path'

import { MA_SEQUENCE_VERSION } from '@/lib/ml/ma-sequence'
import { resolveConfiguredStoragePath } from '@/lib/storage-paths'
import { US_ADJUSTED_PRICE_BASIS } from '@/lib/us-adjusted-ohlcv'

export type UsFoundationPaths = { analytics: string; building: string; analog: string; analogBuilding: string }

export function usFoundationPaths(env: Record<string, string | undefined> = process.env): UsFoundationPaths {
  const analytics = resolveConfiguredStoragePath(path.resolve(
    env.US_ANALYTICS_DB_PATH?.trim()
    || '/Volumes/OWC Express 1M2 80G/stockboard-data/us/stockboard-us.db',
  ))
  const analog = path.resolve(
    env.ANALOG_US_DB_PATH?.trim()
    || path.join(path.dirname(analytics), `analog-sequence-us-v${MA_SEQUENCE_VERSION}.db`),
  )
  return {
    analytics,
    building: path.resolve(env.US_ADJUSTED_FOUNDATION_SHADOW_PATH?.trim() || `${analytics}.${US_ADJUSTED_PRICE_BASIS}.building`),
    analog,
    analogBuilding: path.resolve(
      env.US_ADJUSTED_FOUNDATION_ANALOG_SHADOW_PATH?.trim() || `${analog}.${US_ADJUSTED_PRICE_BASIS}.building`,
    ),
  }
}
