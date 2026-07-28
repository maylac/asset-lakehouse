#!/bin/sh
set -eu

fail() {
  printf '%s\n' "{\"command\":\"${1}\",\"status\":\"failed\",\"results\":[],\"error\":\"${2}\"}"
  exit "${3}"
}

writer_command=""
help_only=false
for argument in "$@"; do
  if [ "$argument" = "--help" ] || [ "$argument" = "-h" ]; then
    help_only=true
    break
  fi
done

if [ "$help_only" = false ]; then
  if [ "${1:-}" = "sync" ]; then
    writer_command="sync"
    uses_sbi=false
    for argument in "$@"; do
      if [ "$argument" = "sbi-securities" ]; then
        uses_sbi=true
        break
      fi
    done

    if [ "$uses_sbi" = true ]; then
      if [ "${SBI_EXECUTIONS_CSV:-}" != "/imports/executions.csv" ] \
        || [ "${SBI_PORTFOLIO_CSV:-}" != "/imports/portfolio.csv" ] \
        || [ -z "${SBI_ACCOUNT_ID:-}" ] \
        || [ -z "${SBI_EXPECTED_SECTIONS:-}" ]; then
        fail sync "SBI configuration is incomplete" 64
      fi
      case "${SBI_ACCOUNT_CURRENCY:-}" in
        JPY|USD) ;;
        *) fail sync "SBI configuration is incomplete" 64 ;;
      esac
      normalized_date="$(date -u -d "${SBI_AS_OF_DATE:-}" '+%Y-%m-%d' 2>/dev/null || true)"
      if [ "$normalized_date" != "${SBI_AS_OF_DATE:-}" ]; then
        fail sync "SBI configuration is incomplete" 64
      fi
      if [ ! -f /imports/executions.csv ] || [ ! -r /imports/executions.csv ] \
        || [ ! -f /imports/portfolio.csv ] || [ ! -r /imports/portfolio.csv ]; then
        fail sync "SBI import files are unavailable" 66
      fi
    fi
  elif [ "${1:-}" = "market" ] && [ "${2:-}" = "sync" ]; then
    writer_command="market sync"
  elif [ "${1:-}" = "reconcile" ] && [ "${2:-}" = "capture-mf" ]; then
    writer_command="reconcile capture-mf"
  elif [ "${1:-}" = "transfers" ]; then
    writer_command="transfers"
  elif [ "${1:-}" = "report" ]; then
    writer_command="report"
  elif [ "${1:-}" = "export" ]; then
    writer_command="export"
  elif [ "${1:-}" = "import" ]; then
    writer_command="import"
  fi
fi

if [ -n "$writer_command" ]; then
  if ! command -v flock >/dev/null 2>&1; then
    fail "$writer_command" "sync lock is unavailable" 69
  fi
  lock_file="${ALH_LOCK_FILE:-/app/state/sync.lock}"
  if ! mkdir -p "$(dirname "$lock_file")" 2>/dev/null; then
    fail "$writer_command" "sync lock is unavailable" 69
  fi
  if ! { exec 9>"$lock_file"; } 2>/dev/null; then
    fail "$writer_command" "sync lock is unavailable" 69
  fi
  if ! flock -n 9 2>/dev/null; then
    fail "$writer_command" "sync lock is already held" 75
  fi
fi

exec node /app/dist/src/cli.js "$@"
