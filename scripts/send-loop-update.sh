#!/bin/bash

set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 \"message\"" >&2
  exit 2
fi

OPENCLAW_BIN="${OPENCLAW_BIN:-openclaw}"
APPFORGE_UPDATE_CHANNEL="${APPFORGE_UPDATE_CHANNEL:-telegram}"
APPFORGE_UPDATE_TARGET="${APPFORGE_UPDATE_TARGET:-${LOOP_GROUP_ID:-}}"
APPFORGE_UPDATE_THREAD="${APPFORGE_UPDATE_THREAD:-${LOOP_TOPIC_ID:-}}"

if [ "${APPFORGE_NOTIFY_DRY_RUN:-0}" = "1" ]; then
  target_status="unset"
  if [ -n "$APPFORGE_UPDATE_TARGET" ]; then
    target_status="configured"
  fi
  printf 'DRY RUN channel=%s target=%s thread=%s message=%s\n' \
    "$APPFORGE_UPDATE_CHANNEL" "$target_status" "${APPFORGE_UPDATE_THREAD:+configured}" "$*"
  exit 0
fi

if [ -z "$APPFORGE_UPDATE_TARGET" ]; then
  echo "AppForge notification error: set APPFORGE_UPDATE_TARGET or LOOP_GROUP_ID" >&2
  exit 2
fi

args=(
  message send
  --channel "$APPFORGE_UPDATE_CHANNEL"
  --target "$APPFORGE_UPDATE_TARGET"
  --message "$*"
)

if [ -n "$APPFORGE_UPDATE_THREAD" ]; then
  args+=(--thread-id "$APPFORGE_UPDATE_THREAD")
fi

"$OPENCLAW_BIN" "${args[@]}"
