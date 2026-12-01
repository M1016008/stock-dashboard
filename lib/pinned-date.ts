// An opt-in YYYY-MM-DD date read from an environment variable. The us-rebuild restarts keep prices at a fixed
// date while the clock moves on, so a few dates that normally follow the clock can be pinned. Unset or blank
// returns null; anything that is not a real calendar date throws with the variable's name.
export function pinnedIsoDate(raw: string | null | undefined, name: string): string | null {
  const pinned = raw?.trim()
  if (!pinned) return null
  const parsed = new Date(`${pinned}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pinned) || Number.isNaN(parsed.getTime())
    || parsed.toISOString().slice(0, 10) !== pinned) {
    throw new Error(`${name} must be a YYYY-MM-DD date: ${pinned}`)
  }
  return pinned
}
