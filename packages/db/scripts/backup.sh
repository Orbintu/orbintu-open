#!/usr/bin/env bash
# PR58 release-gate remediation: real operational backup tooling — the
# same pg_dump mechanism packages/db/tests/backup-restore.test.ts already
# proves works, packaged as something a real scheduler (cron, a systemd
# timer, or a hosting platform's own scheduled-job feature) can actually
# invoke. This script provisions nothing and requires no credentials
# beyond DATABASE_URL, which the operator already has to supply to run
# this platform at all — see AGENTS.md's "Operational backup runbook"
# for how to point a real scheduler at it.
set -euo pipefail

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL must be set" >&2
  exit 1
fi

OUT_DIR="${1:-./backups}"
mkdir -p "$OUT_DIR"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="$OUT_DIR/orbintu-$TIMESTAMP.sql"

pg_dump --no-owner --no-privileges -f "$OUT_FILE" "$DATABASE_URL"

echo "Backup written to $OUT_FILE"
