// Opt-in for the 2026-11-27 rebuild (us-rebuild plist). The US adjusted foundation's periodic status writes
// land in the shared source DB, and each one changes PRAGMA data_version for every JP reader of it: the JP integrated
// screener drops a watermark read whenever that happens during the read (2026-11-30: 5 of 5 daily runs).
// US_FOUNDATION_DB_HEARTBEAT_MINUTES=0 stops the timer and US_FOUNDATION_LOCK_LEASE_HOURS takes a lease that
// covers the run instead. Other jobs judge this lock by its owner PID first (cleanupOrphanedUpdateLocks,
// maintenance-db, guard-ml-freshness) and by lease expiry second (cleanupExpiredUpdateLocks), never by
// heartbeat_at alone, so it keeps blocking US writers while this process is alive and frees when it is not.
export function usFoundationLockSettings(
  env: Record<string, string | undefined>,
): { leaseSeconds: number; heartbeatMs: number | null } {
  const rawLease = env.US_FOUNDATION_LOCK_LEASE_HOURS?.trim()
  const rawHeartbeat = env.US_FOUNDATION_DB_HEARTBEAT_MINUTES?.trim()
  const leaseHours = rawLease ? Number(rawLease) : 72
  if (!Number.isInteger(leaseHours) || leaseHours < 1 || leaseHours > 720) {
    throw new Error(`US_FOUNDATION_LOCK_LEASE_HOURS must be an integer from 1 to 720: ${rawLease}`)
  }
  const heartbeatMinutes = rawHeartbeat ? Number(rawHeartbeat) : 1
  // Capped at one day: setInterval treats anything above 2^31-1 ms (about 24.8 days) as 1 ms.
  if (
    !Number.isInteger(heartbeatMinutes) || heartbeatMinutes < 0 || heartbeatMinutes > 24 * 60
    || heartbeatMinutes >= leaseHours * 60
  ) {
    throw new Error(
      `US_FOUNDATION_DB_HEARTBEAT_MINUTES must be an integer from 0 to 1440 and below the lease: ${rawHeartbeat}`,
    )
  }
  if (heartbeatMinutes === 0 && !rawLease) {
    throw new Error('US_FOUNDATION_DB_HEARTBEAT_MINUTES=0 needs US_FOUNDATION_LOCK_LEASE_HOURS set for the whole run')
  }
  return {
    leaseSeconds: leaseHours * 60 * 60,
    heartbeatMs: heartbeatMinutes === 0 ? null : heartbeatMinutes * 60 * 1_000,
  }
}
