#!/usr/bin/env bash
# Fails if any compiled contract contains an opcode that Aevum's Shanghai EVM rejects.
# Disassembles instead of grepping hex, so PUSH data can't cause false hits.
#
# Scans the constructor and the runtime code of every artifact, and stops where that code ends. What follows it is
# data (string and hash constants, the creation code of contracts it deploys), and a disassembler reads those bytes
# as opcodes: keccak256("session key") holds 0x49, which is BLOBHASH. The source map has one entry per instruction
# of the code, which gives the stopping point. A contract embedded as data is scanned through its own artifact.
set -euo pipefail

out_dir="${1:-contracts/out}"
banned='^(TLOAD|TSTORE|MCOPY|BLOBHASH|BLOBBASEFEE)$'

# Run after forge build. Foundry writes no output directory when there are no sources yet.
if [ ! -d "$out_dir" ]; then
  echo "check-shanghai: 0 contracts checked (no build output at $out_dir)"
  exit 0
fi

# Prints the banned opcodes in the code that the artifact holds under .bytecode or .deployedBytecode.
banned_opcodes() {
  local artifact="$1" key="$2" code map instructions
  code=$(jq -r ".$key.object // empty" "$artifact")
  if [ -z "$code" ] || [ "$code" = "0x" ]; then return 0; fi
  map=$(jq -r ".$key.sourceMap // empty" "$artifact")
  if [ -z "$map" ]; then
    echo "check-shanghai: $artifact has no source map for .$key" >&2
    return 1
  fi
  instructions=$(($(printf '%s' "$map" | tr -cd ';' | wc -c) + 1))
  cast disassemble "$code" | awk -v n="$instructions" 'NR <= n {print $2}' | grep -E "$banned" | sort -u || true
}

checked=0
failed=0
while IFS= read -r artifact; do
  code=$(jq -r '.deployedBytecode.object // empty' "$artifact")
  [ -z "$code" ] || [ "$code" = "0x" ] && continue
  checked=$((checked + 1))
  hits=$( (banned_opcodes "$artifact" bytecode && banned_opcodes "$artifact" deployedBytecode) | sort -u) || failed=1
  if [ -n "$hits" ]; then
    echo "check-shanghai: $artifact uses $(echo "$hits" | tr '\n' ' ')" >&2
    failed=1
  fi
done < <(find "$out_dir" -name '*.json' -not -path '*/build-info/*')

echo "check-shanghai: $checked contracts checked"
exit "$failed"
