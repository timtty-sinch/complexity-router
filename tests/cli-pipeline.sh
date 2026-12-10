#!/usr/bin/env bash
# End-to-end pipeline through the pi CLI: one `pi -p --mode json --model router/auto` run per case,
# checking the routing decision in the log and the physical model in the final assistant message.
#
# Usage: bash tests/cli-pipeline.sh                 # real routing to Claude (needs `pi auth login anthropic`)
#        ROUTER_DRY_RUN=1 bash tests/cli-pipeline.sh # answers come from the local model
set -uo pipefail
cd "$(dirname "$0")/.."

LOG=.pi/routing-log.jsonl
EXT=.pi/extensions/complexity-router/index.ts
mkdir -p .pi && touch "$LOG"

cases=(
  "haiku|What is the default port for PostgreSQL? Answer with the number only."
  "sonnet|Write a Python function that parses an ISO-8601 duration like P1DT2H into seconds, with three pytest cases. Do not use tools."
  "opus|Design the data model and consistency strategy for a multi-region, exactly-once payments ledger, including how to migrate from a single Postgres instance. Keep it under 200 words. Do not use tools."
)

failures=0
for entry in "${cases[@]}"; do
  expect="${entry%%|*}"
  prompt="${entry#*|}"
  before=$(wc -l < "$LOG")
  started=$(date +%s)

  # -ne + -e loads only the router, without needing project trust for .pi/extensions.
  last=$(pi -p --mode json --no-session -ne -e "$EXT" --model router/auto --tools read,ls "$prompt" 2>/dev/null |
    jq -c 'select(.type == "message_end" and .message.role == "assistant") | .message' 2>/dev/null | tail -1)
  model=$(jq -r 'if . == null then "none" else "\(.provider)/\(.model)" end' <<< "${last:-null}")
  stop=$(jq -r '.stopReason // "none"' <<< "${last:-null}")
  reply=$(jq -r '(.errorMessage // ([.content[]? | select(.type == "text") | .text] | join(" "))) | gsub("\\s+"; " ") | .[0:140]' <<< "${last:-null}")

  decision=$(tail -n +"$((before + 1))" "$LOG" | head -1)
  tier=$(jq -r '.tier // "?"' <<< "${decision:-null}")
  score=$(jq -r '.score // .source // "?"' <<< "${decision:-null}")
  logged=$(jq -r '.dispatched // "?"' <<< "${decision:-null}")
  why=$(jq -r '.reason // "no routing log entry"' <<< "${decision:-null}")

  if [[ "$tier" == "$expect" && "$model" == "$logged" && "$stop" != "error" ]]; then status="ok  "; else status="FAIL"; failures=$((failures + 1)); fi
  echo "$status expect $expect, routed $tier ($score) -> $model in $(( $(date +%s) - started ))s"
  echo "     why: $why"
  echo "     reply ($stop): $reply"
done

echo
if (( failures )); then echo "$failures of ${#cases[@]} case(s) failed"; exit 1; fi
echo "all ${#cases[@]} cases passed"
