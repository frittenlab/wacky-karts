#!/bin/sh
# Response-header check for a running wacky-karts container (PLAN.md §5.2),
# called by `make image-test`. Usage: deploy/check-headers.sh <container>
#
# Checks: security headers on every location (nginx drops inherited
# add_header in locations that set their own), immutable caching only for
# Vite's hashed /assets/, ETag revalidation for /media/, no source maps.
#
# Headers come from `curl -I` on the host; on macOS nerdctl publishes the
# port inside its Lima VM only, so it falls back to busybox `wget -S`
# inside the container.
set -eu

container=${1:?usage: $0 <container>}
fail=0

headers() {
  curl -fsSI --retry 5 --retry-delay 1 --retry-connrefused "http://localhost:8080$1" 2>/dev/null ||
    nerdctl exec "$container" wget -S --spider -q "http://127.0.0.1:8080$1" 2>&1
}

expect() {
  path=$1
  pattern=$2
  if headers "$path" | grep -qi "^ *$pattern"; then
    echo "ok   $path: $pattern"
  else
    echo "FAIL $path: missing $pattern"
    fail=1
  fi
}

reject() {
  path=$1
  pattern=$2
  if headers "$path" | grep -qi "^ *$pattern"; then
    echo "FAIL $path: unexpected $pattern"
    fail=1
  else
    echo "ok   $path: no $pattern"
  fi
}

js=$(nerdctl exec "$container" ls /usr/share/nginx/html/assets | grep -m1 '\.js$')

for path in / /healthz /media/manifest.json "/assets/$js"; do
  expect "$path" 'x-content-type-options: nosniff'
  expect "$path" 'referrer-policy: no-referrer'
  expect "$path" "content-security-policy: default-src 'self'"
done

expect / 'cache-control: no-cache'
expect /media/manifest.json 'cache-control: no-cache'
expect /media/manifest.json 'etag:'
reject /media/manifest.json 'cache-control: .*immutable'
expect "/assets/$js" 'cache-control: .*immutable'

if nerdctl exec "$container" sh -c 'ls /usr/share/nginx/html/assets/*.map' >/dev/null 2>&1; then
  echo "FAIL source maps present in /assets/"
  fail=1
else
  echo "ok   no source maps"
fi

exit "$fail"
