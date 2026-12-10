#!/usr/bin/env bash
set -euo pipefail

mkdir -p backups
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' \
  > "backups/database-${stamp}.sql"

docker compose exec -T app tar -czf - -C /app/public uploads \
  > "backups/uploads-${stamp}.tar.gz"

printf 'Backup created:\n  backups/database-%s.sql\n  backups/uploads-%s.tar.gz\n' "$stamp" "$stamp"
