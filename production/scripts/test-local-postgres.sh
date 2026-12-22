#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
name=mina-core-test-$(openssl rand -hex 4)
pass=$(openssl rand -hex 24)
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run --detach --name "$name" -e POSTGRES_PASSWORD="$pass" -p 127.0.0.1::5432 postgres:16 >/dev/null
ready=0
for (( i=0; i<45; i++ )); do
  if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then echo 'Disposable PostgreSQL did not start' >&2; exit 1; fi
port=$(docker port "$name" 5432/tcp | awk -F: '{print $NF}')
export DATABASE_URL="postgres://postgres:$pass@127.0.0.1:$port/postgres"
"${CARGO:-cargo}" test --locked --manifest-path "$here/Cargo.toml"
