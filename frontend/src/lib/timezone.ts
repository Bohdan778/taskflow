/** The IANA zone this device is set to, as the browser names it. */
export const browserTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone

const canonical = new Map<string, string>()

/** The browser's own name for a zone: Europe/Kiev for Europe/Kyiv. */
function canonicalZone(zone: string): string {
  let name = canonical.get(zone)
  if (name === undefined) {
    try {
      name = new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions()
        .timeZone
    } catch {
      name = zone // Not a zone the browser knows: only equal to itself.
    }
    canonical.set(zone, name)
  }
  return name
}

/**
 * Whether two IANA names are the same zone: browsers report some zones by
 * an older name (Europe/Kiev, Asia/Calcutta) than the one a user may have
 * saved (Europe/Kyiv, Asia/Kolkata).
 */
export function sameZone(a: string, b: string): boolean {
  return a === b || canonicalZone(a) === canonicalZone(b)
}
