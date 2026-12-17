// Sets the theme class before the first paint, so a dark theme does not
// flash light while React loads. index.html loads it as a plain blocking
// script, not inline: the site's Content-Security-Policy allows no inline
// script (caddy/Caddyfile, #235). Keep the storage key, the values and the
// "system" default in sync with src/components/theme-provider.tsx.
;(function () {
  var theme = null
  try {
    theme = window.localStorage.getItem("theme")
  } catch (error) {
    // Storage is blocked: follow the system setting.
  }
  if (theme !== "dark" && theme !== "light") {
    theme = window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light"
  }
  document.documentElement.classList.add(theme)
})()
