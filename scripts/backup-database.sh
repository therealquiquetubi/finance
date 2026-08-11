#!/usr/bin/env bash
set -euo pipefail

project_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_directory"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

: "${POSTGRES_BACKUP_PATH:?Set POSTGRES_BACKUP_PATH to a directory outside the PostgreSQL data path}"
postgres_user="${POSTGRES_USER:-finance}"
postgres_database="${POSTGRES_DB:-finance}"

container_exec() {
  if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
    "${CONTAINER_ENGINE:-docker}" exec -i "$POSTGRES_CONTAINER" "$@"
  else
    docker compose exec -T postgres "$@"
  fi
}

mkdir -p "$POSTGRES_BACKUP_PATH"
chmod 700 "$POSTGRES_BACKUP_PATH"
umask 077

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
backup_file="$POSTGRES_BACKUP_PATH/finance-${timestamp}.dump"
partial_file="${backup_file}.partial"

cleanup() { rm -f -- "$partial_file"; }
trap cleanup EXIT

container_exec \
  pg_dump --username="$postgres_user" --dbname="$postgres_database" \
    --format=custom --compress=6 --no-owner --no-acl > "$partial_file"

container_exec pg_restore --list < "$partial_file" > /dev/null
mv -- "$partial_file" "$backup_file"
trap - EXIT

echo "Verified backup created: $backup_file"
