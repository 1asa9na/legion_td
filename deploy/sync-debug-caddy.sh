#!/bin/sh
# Add or remove only the debug site on the host Caddy.
# Game site in deploy/host.caddy is left as it is.
# DEBUG_WEB_HOST is a hostname, no scheme. Empty: debug site is removed.
set -eu

host="${DEBUG_WEB_HOST:-}"
host="${host#https://}"
host="${host#http://}"
host="${host%%/*}"

if ! docker inspect caddy >/dev/null 2>&1; then
  echo "caddy container not found, debug host not applied"
  exit 0
fi

tmp="$(mktemp)"
docker exec caddy cat /etc/caddy/Caddyfile > "$tmp"

# Drop a previous debug block if present.
awk '
  $0 == "# BEGIN legion-td-debug" { skip=1; next }
  $0 == "# END legion-td-debug" { skip=0; next }
  skip != 1 { print }
' "$tmp" > "${tmp}.next"
mv "${tmp}.next" "$tmp"

if [ -n "$host" ]; then
  {
    echo ""
    echo "# BEGIN legion-td-debug"
    echo "${host} {"
    echo "	reverse_proxy legion-td-debug:8788"
    echo "}"
    echo "# END legion-td-debug"
  } >> "$tmp"
fi

docker cp "$tmp" caddy:/etc/caddy/Caddyfile
rm -f "$tmp"
docker exec caddy caddy reload --config /etc/caddy/Caddyfile
