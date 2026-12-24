// Sets the theme class before the first paint, so a dark theme does not
// flash light while React loads. index.html loads it as a plain blocking
// script, not inline: the site's Content-Security-Policy allows no inline
// script (caddy/Caddyfile, #235). Keep the storage key, the values and the
// "system" default in sync with src/components/theme-provider.tsx.
;(function () {
  // Inside Telegram (#204) its theme wins: from the launch in the address,
  // or, after a reload, from the copy src/lib/telegram/mini-app.ts saved.
  // The light or dark rule is telegramScheme's in src/lib/telegram/theme.ts.
  function telegramTheme() {
    try {
      if (
        !window.TelegramWebviewProxy &&
        !(window.external && typeof window.external.notify === "function")
      ) {
        return null
      }
      var hash = window.location.hash
      var launch = /[#&?]tgWebAppThemeParams=([^&]*)/.exec(hash)
      // A launch without a theme has none; an earlier one's does not count.
      if (!launch && /[#&?]tgWebApp/.test(hash)) return null
      var params = launch
        ? JSON.parse(decodeURIComponent(launch[1].replace(/\+/g, " ")))
        : JSON.parse(window.sessionStorage.getItem("taskflow.telegramLaunch"))
            .theme
      var color = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(
        params.bg_color
      )
      var r = parseInt(color[1], 16)
      var g = parseInt(color[2], 16)
      var b = parseInt(color[3], 16)
      return Math.sqrt(0.299 * r * r + 0.587 * g * g + 0.114 * b * b) < 120
        ? "dark"
        : "light"
    } catch (error) {
      // No launch, no theme in it or a broken one: the site's own theme.
      return null
    }
  }

  var theme = telegramTheme()
  if (theme === null) {
    try {
      theme = window.localStorage.getItem("theme")
    } catch (error) {
      // Storage is blocked: follow the system setting.
    }
  }
  if (theme !== "dark" && theme !== "light") {
    theme = window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light"
  }
  document.documentElement.classList.add(theme)
})()
