#!/usr/bin/env bash
# Fails if any compiled contract contains an opcode that Aevum's Shanghai EVM rejects.
# Disassembles instead of grepping hex, so PUSH data can't cause false hits.
set -euo pipefail

out_dir="${1:-contracts/out}"
banned='^(TLOAD|TSTORE|MCOPY|BLOBHASH|BLOBBASEFEE)$'

# Run after forge build. Foundry writes no output directory when there are no sources yet.
if [ ! -d "$out_dir" ]; then
  echo "check-shanghai: 0 contracts checked (no build output at $out_dir)"
  exit 0
fi

checked=0
failed=0
while IFS= read -r artifact; do
  code=$(jq -r '.deployedBytecode.object // empty' "$artifact")
  [ -z "$code" ] || [ "$code" = "0x" ] && continue
  checked=$((checked + 1))
  hits=$(cast disassemble "$code" | awk '{print $2}' | grep -E "$banned" | sort -u || true)
  if [ -n "$hits" ]; then
    echo "check-shanghai: $artifact uses $(echo "$hits" | tr '\n' ' ')" >&2
    failed=1
  fi
done < <(find "$out_dir" -name '*.json' -not -path '*/build-info/*')

echo "check-shanghai: $checked contracts checked"
exit "$failed"
