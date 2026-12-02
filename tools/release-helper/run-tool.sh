#!/bin/zsh
# Runs the release helper with the local stack and the release account (secrets stay in .env.local).
set -e
cd /Users/vlazzara/Desktop/misc/saver
set -a
. ./.env.local
set +a
export SAVER_SUPABASE_URL=http://127.0.0.1:54321
export SAVER_SUPABASE_ANON_KEY="$(~/.local/bin/supabase status -o json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["ANON_KEY"])')"
export SAVER_USER_EMAIL=dev@example.com
export SAVER_MAC_APP=/Users/vlazzara/Desktop/misc/saver/dist/mac/Saver.app
exec /tmp/saver-release/tool/.build/release/saver-release-tool "$@"
