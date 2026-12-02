#!/usr/bin/env bash
# Deploys scripts/pages-site/ (or the directory in $1) to the Cloudflare Pages project in .env.local.
# Creates the project on the first run. Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, PAGES_PROJECT.
set -eu
source "$(dirname "${BASH_SOURCE[0]}")/lib-env.sh"
load_env
: "${CLOUDFLARE_API_TOKEN:?set in .env.local}" "${CLOUDFLARE_ACCOUNT_ID:?set in .env.local}" "${PAGES_PROJECT:?set in .env.local}"
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID
WRANGLER="wrangler@4.147.0"
DIR="${1:-$ROOT/scripts/pages-site}"

if ! pnpm dlx "$WRANGLER" pages project list 2>/dev/null | grep -q "$PAGES_PROJECT"; then
  pnpm dlx "$WRANGLER" pages project create "$PAGES_PROJECT" --production-branch main
fi
pnpm dlx "$WRANGLER" pages deploy "$DIR" --project-name "$PAGES_PROJECT" --branch main
echo "Check: curl -s https://$PAGES_PROJECT.pages.dev/updates.json"
