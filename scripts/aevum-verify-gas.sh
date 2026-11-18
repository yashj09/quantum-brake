#!/usr/bin/env bash
# Runs LmsVerifier.verify on the worst-case vector against a live Aevum node, read-only, and prints the gas it used.
# eth_call places the verifier and a probe contract at unused addresses through a state override; nothing is sent.
# Aevum's eth_estimateGas takes no state override, so the probe measures gas with GAS around one STATICCALL.
set -euo pipefail

rpc="${1:-https://rpc-test.qday.info}"
vector=contracts/test/vectors/worst-case.json
verifier=00000000000000000000000000000000000ab0e1
probe_address=0x00000000000000000000000000000000000000b0
# CALLDATACOPY the input, GAS, STATICCALL the verifier, GAS. Returns verify's 64 bytes, then success, then the gas delta.
probe="0x365f5f375a60405f365f73${verifier}5afa5a90604052900360605260805ff3"

code=$(jq -r .deployedBytecode.object contracts/out/LmsVerifier.sol/LmsVerifier.json)
data=$(cast calldata "verify(bytes,bytes,bytes)" \
  "$(jq -r '.[0].publicKey' "$vector")" "$(jq -r '.[0].message' "$vector")" "$(jq -r '.[0].signature' "$vector")")

result=$(jq -n --arg to "$probe_address" --arg data "$data" --arg v "0x$verifier" --arg code "$code" --arg probe "$probe" \
  '{jsonrpc: "2.0", id: 1, method: "eth_call",
    params: [{to: $to, data: $data, gas: "0x1c9c380"}, "latest", {($v): {code: $code}, ($to): {code: $probe}}]}' |
  curl -sf -m 30 -H 'content-type: application/json' --data @- "$rpc" | jq -er .result)

word() { cast to-dec "0x${result:$((2 + 64 * $1)):64}"; }
echo "node: $(cast rpc --rpc-url "$rpc" web3_clientVersion)"
echo "valid=$(word 0) q=$(word 1) call_success=$(word 2)"
echo "gas: $(word 3) (verify execution + 2,600 cold account access + 16 for the probe's opcodes)"
