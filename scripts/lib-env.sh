#!/usr/bin/env bash
# Sourced by the other scripts. Exports KEY=value lines from .env.local in the repository root
# without overriding variables that are already set. Plain lines only: nothing is evaluated.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

load_env() {
  local file="$ROOT/.env.local" line key value
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in '' | '#'*) continue ;; esac
    key="${line%%=*}"
    value="${line#*=}"
    case "$key" in *[!A-Za-z0-9_]* | '') continue ;; esac
    [ -z "${!key:-}" ] && export "$key=$value"
  done <"$file"
  return 0
}
