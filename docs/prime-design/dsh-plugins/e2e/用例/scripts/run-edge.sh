#!/bin/bash
# PDT e2e 阶段②：四场景串行（共享端口，避免竞态）。每场景：重启 fakes → 清证据 → 驱动 → 归档。
set -u
BASE=/tmp/dsh-e2e-pdt
SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
LEDGER="$(cd "$SCRIPTS/../.." && pwd)/结果/证据/②边界异常"
mkdir -p "$LEDGER"

ONLY="${1:-}"
for s in edge badpreset sessionid concurrent; do
  if [ -n "$ONLY" ] && [ "$ONLY" != "$s" ]; then continue; fi
  echo "=== scenario: $s ==="
  pkill -f "fakes.mjs" 2>/dev/null; sleep 1
  rm -rf "$BASE/evidence"; mkdir -p "$BASE/evidence"
  PDT_EV_DIR="$BASE/evidence" node "$SCRIPTS/fakes.mjs" > "$BASE/evidence/fakes.out" 2>&1 &
  FAKES_PID=$!
  for i in $(seq 1 40); do
    if curl -s http://127.0.0.1:4399/connections >/dev/null 2>&1; then break; fi
    sleep 0.5
  done
  PDT_EV_DIR="$BASE/evidence" node "$SCRIPTS/drive-edge.mjs" "$s" > "$BASE/evidence/driver.out" 2>&1
  echo "scenario $s exit=$?"
  grep -E "^(PASS|FAIL|PDT-SUMMARY)" "$BASE/evidence/driver.out" || tail -20 "$BASE/evidence/driver.out"
  kill "$FAKES_PID" 2>/dev/null; pkill -f "fakes.mjs" 2>/dev/null; sleep 1
  rm -rf "$LEDGER/$s"; mkdir -p "$LEDGER/$s"
  cp -r "$BASE/evidence/." "$LEDGER/$s/"
done
echo "=== all done ==="
