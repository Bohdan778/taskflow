#!/bin/sh
# Checks a running frontend image (#233) over HTTP. CI runs it after
# `docker run`; locally:
#
#   docker build -t taskflow-frontend --build-arg VITE_API_URL=http://localhost:8000 frontend
#   docker run -d --name tf-web -p 127.0.0.1:8080:8080 taskflow-frontend
#   sh frontend/scripts/check-image.sh http://127.0.0.1:8080
#
# Exits non-zero on the first failed check and says which one.
set -eu

base=${1:?usage: check-image.sh BASE_URL, e.g. http://127.0.0.1:8080}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# get PATH [curl options]: the body goes to $tmp/body, the headers to
# $tmp/headers (lower case), and the status is printed.
get() {
  path=$1
  shift
  curl --silent --show-error --output "$tmp/body" --dump-header "$tmp/raw" \
    --write-out '%{http_code}' "$@" "$base$path"
  tr 'A-Z' 'a-z' <"$tmp/raw" | tr -d '\r' >"$tmp/headers"
}

header() {
  sed -n "s/^$1: //p" "$tmp/headers" | tail -n 1
}

# The app's page: index.html with the React root, never cached, so a new
# build reaches users on their next load.
check_page() {
  status=$(get "$1")
  [ "$status" = 200 ] || fail "$1 answered $status, expected 200"
  grep -q '<div id="root"></div>' "$tmp/body" || fail "$1 is not the app's index.html"
  case $(header content-type) in
    text/html*) ;;
    *) fail "$1 has Content-Type '$(header content-type)', expected text/html" ;;
  esac
  case $(header cache-control) in
    *no-cache*) ;;
    *) fail "$1 has Cache-Control '$(header cache-control)', expected no-cache" ;;
  esac
  echo "ok: $1 serves index.html, not cached"
}

check_page /
# Deep routes are the router's: after a reload the server returns index.html
# for them instead of a 404.
check_page /tasks/1
check_page /projects/1

# A hashed asset that index.html loads: served with its own type, cached for
# a year (its name changes with its content) and compressed.
get / >/dev/null
asset=$(grep -o '/assets/[^"]*\.js' "$tmp/body" | head -n 1)
[ -n "$asset" ] || fail "index.html loads no /assets/*.js"
status=$(get "$asset" --header 'Accept-Encoding: gzip')
[ "$status" = 200 ] || fail "$asset answered $status, expected 200"
case $(header content-type) in
  *javascript*) ;;
  *) fail "$asset has Content-Type '$(header content-type)', expected JavaScript" ;;
esac
case $(header cache-control) in
  *immutable*) ;;
  *) fail "$asset has Cache-Control '$(header cache-control)', expected immutable" ;;
esac
[ "$(header content-encoding)" = gzip ] || fail "$asset is not gzip-compressed"
echo "ok: $asset is JavaScript, immutable, gzip"

# A missing asset is a 404, not index.html: the browser would otherwise run
# HTML as a script after a deploy removed an old chunk.
status=$(get /assets/missing-chunk.js)
[ "$status" = 404 ] || fail "/assets/missing-chunk.js answered $status, expected 404"
echo "ok: a missing asset is a 404"

# Files from public/ are served as they are.
status=$(get /favicon.svg)
[ "$status" = 200 ] || fail "/favicon.svg answered $status, expected 200"
case $(header content-type) in
  image/svg+xml*) ;;
  *) fail "/favicon.svg has Content-Type '$(header content-type)', expected image/svg+xml" ;;
esac
echo "ok: /favicon.svg"

# The theme script that index.html loads before the app (#235): JavaScript
# under a fixed name, so never cached.
status=$(get /theme-init.js)
[ "$status" = 200 ] || fail "/theme-init.js answered $status, expected 200"
case $(header content-type) in
  *javascript*) ;;
  *) fail "/theme-init.js has Content-Type '$(header content-type)', expected JavaScript" ;;
esac
case $(header cache-control) in
  *no-cache*) ;;
  *) fail "/theme-init.js has Cache-Control '$(header cache-control)', expected no-cache" ;;
esac
echo "ok: /theme-init.js is JavaScript, not cached"

# nginx does not say its version.
case $(header server) in
  *[0-9]*) fail "Server header '$(header server)' shows the version" ;;
esac
echo "ok: no server version"

echo "All frontend image checks passed."
