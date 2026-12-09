/** The IANA zone this device is set to, as the browser names it. */
export const browserTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone
