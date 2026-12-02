#!/bin/zsh
set -e
cd /Users/vlazzara/Desktop/misc/saver
export SAVER_USER_PASSWORD="$(grep -E '^SAVER_USER_PASSWORD=' .env.local | cut -d= -f2-)"
export SAVER_USER_EMAIL=dev@example.com SAVER_USER_ID=c80f2269-f8b3-4d48-8fcf-854f886fe94a
# SAVER_E2E_DIST: a copy of a build or an unzipped XPI; SAVER_NOTE: the note text (release_save.spec.ts).
export SKIP_BUILD=1 SAVER_E2E_DIST="${SAVER_E2E_DIST:-/tmp/saver-release/ext-dist}"
export SAVER_EVIDENCE_DIR="${SAVER_EVIDENCE_DIR:-/Users/vlazzara/Desktop/misc/saver/dist/evidence}"
cd extension && exec pnpm exec vitest run --config vitest.e2e.config.ts release_save
