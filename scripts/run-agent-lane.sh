#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: run-agent-lane.sh --agent ID --session-key KEY --message-file PATH --deadline-seconds N [--thinking LEVEL] [--model MODEL]" >&2
  exit 2
}

agent=""
session_key=""
message_file=""
deadline_seconds=""
thinking="high"
model=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --agent) agent="${2:-}"; shift 2 ;;
    --session-key) session_key="${2:-}"; shift 2 ;;
    --message-file) message_file="${2:-}"; shift 2 ;;
    --deadline-seconds) deadline_seconds="${2:-}"; shift 2 ;;
    --thinking) thinking="${2:-}"; shift 2 ;;
    --model) model="${2:-}"; shift 2 ;;
    *) usage ;;
  esac
done

[[ -n "$agent" && -n "$session_key" && -n "$message_file" && -n "$deadline_seconds" ]] || usage
[[ "$session_key" == "agent:${agent}:"* ]] || { echo "session key must be scoped to agent:${agent}" >&2; exit 2; }
[[ -f "$message_file" ]] || { echo "message file does not exist: $message_file" >&2; exit 2; }
[[ "$deadline_seconds" =~ ^[1-9][0-9]*$ ]] || { echo "deadline seconds must be a positive integer" >&2; exit 2; }
command -v openclaw >/dev/null || { echo "openclaw is unavailable" >&2; exit 127; }
command -v timeout >/dev/null || { echo "GNU timeout is unavailable" >&2; exit 127; }

command=(
  openclaw agent
  --agent "$agent"
  --session-key "$session_key"
  --message-file "$message_file"
  --thinking "$thinking"
  --timeout 0
  --json
)
if [[ -n "$model" ]]; then command+=(--model "$model"); fi

# OpenClaw's finite --timeout path can start an embedded fallback after a
# Gateway timeout while the accepted Gateway run is still alive. Use an
# effectively unbounded Gateway request and let GNU timeout signal the CLI;
# the CLI's signal bridge then sends chat.abort for the accepted run.
set +e
timeout --signal=TERM --kill-after=15s "${deadline_seconds}s" "${command[@]}"
status=$?
set -e
if [[ $status -eq 0 ]]; then exit 0; fi
if [[ $status -eq 124 || $status -eq 137 ]]; then
  echo "AppForge lane deadline reached; Gateway abort was requested and no fallback lane was started." >&2
fi
exit "$status"
