#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:---local}"
ACTION="${2:-}"

case "$TARGET" in
  --local)
    LOCAL=true
    SQL_COMMAND=raw
    ;;
  --remote)
    LOCAL=false
    SQL_COMMAND=query
    ;;
  *)
    echo "Usage: $0 --local|--remote migrate|seed" >&2
    exit 1
    ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/.."

DATABASE_ID="$(node --input-type=module -e '
  import config from "./cloudflare.config.ts"
  console.log(config.worker.env.DB.id)
')"

case "$ACTION" in
  migrate)
    exec pnpm exec cf d1 migrations apply "$DATABASE_ID" --dir drizzle --local="$LOCAL"
    ;;
  seed)
    exec pnpm exec cf d1 "$SQL_COMMAND" "$DATABASE_ID" --sql "$(cat scripts/seed/teams.sql)" --local="$LOCAL"
    ;;
  *)
    echo "Usage: $0 --local|--remote migrate|seed" >&2
    exit 1
    ;;
esac
