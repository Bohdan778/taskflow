/** Leaves the app for another site, in this tab. Its own module, so tests can
 * replace it: jsdom does not navigate. */
export function leaveTo(url: string) {
  window.location.assign(url)
}
