#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: npm run db:restore -- /absolute/path/backup.dump target_database" >&2
  exit 2
fi

backup_file="$(realpath -- "$1")"
target_database="$2"
if [[ ! -f "$backup_file" ]]; then
  echo "Backup file does not exist: $backup_file" >&2
  exit 2
fi
if [[ ! "$target_database" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo "Target database name is invalid" >&2
  exit 2
fi

project_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_directory"
if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

postgres_user="${POSTGRES_USER:-finance}"
production_database="${POSTGRES_DB:-finance}"

container_exec() {
  if [[ -n "${POSTGRES_CONTAINER:-}" ]]; then
    "${CONTAINER_ENGINE:-docker}" exec -i "$POSTGRES_CONTAINER" "$@"
  else
    docker compose exec -T postgres "$@"
  fi
}

container_exec pg_restore --list < "$backup_file" > /dev/null

if [[ "$target_database" == "$production_database" ]]; then
  if [[ "${ALLOW_PRODUCTION_RESTORE:-}" != "1" || "${CONFIRM_PRODUCTION_RESTORE:-}" != "$production_database" ]]; then
    echo "Refusing to replace production database '$production_database'." >&2
    echo "Set ALLOW_PRODUCTION_RESTORE=1 and CONFIRM_PRODUCTION_RESTORE=$production_database only during an approved recovery." >&2
    exit 3
  fi
else
  exists="$(container_exec psql --username="$postgres_user" --dbname="$production_database" --tuples-only --no-align --command="SELECT 1 FROM pg_database WHERE datname = '$target_database'")"
  if [[ "$exists" == "1" && "${ALLOW_REPLACE_TARGET:-}" != "1" ]]; then
    echo "Target database already exists. Set ALLOW_REPLACE_TARGET=1 to replace this disposable target." >&2
    exit 3
  fi
fi

container_exec dropdb --username="$postgres_user" --if-exists --force "$target_database"
container_exec createdb --username="$postgres_user" "$target_database"
container_exec pg_restore --username="$postgres_user" --dbname="$target_database" \
  --no-owner --no-acl --exit-on-error < "$backup_file"
container_exec psql --username="$postgres_user" --dbname="$target_database" \
  --tuples-only --no-align --command="SELECT count(*) FROM schema_migrations" > /dev/null

echo "Restore completed and schema verified in database: $target_database"
