"""Extract RFC 8554 Appendix F Test Case 2 into LMS vectors.

Test Case 2 is a two-level HSS signature. Its top level is LMS_SHA256_M32_H10
with LMOTS_SHA256_N32_W4, and the top-level LMS signature signs the encoded
level-2 LMS public key. This script writes that top-level triple as a vector,
plus the published top-level SEED and I (Appendix A derivation) as key data.

Run: python3 -I tools/vectors/rfc8554-tc2.py
"""

import hashlib
import json
import re
import sys
import urllib.request
from pathlib import Path

RFC_URL = "https://www.rfc-editor.org/rfc/rfc8554.txt"
RFC_SHA256 = "d5bfdbd457dfe7bc5f67cc1f62482999c2f55bf8033f2af56da323f2ffc2c055"
OUT_DIR = Path(__file__).resolve().parents[2] / "contracts" / "test" / "vectors"

# Values start at column 15, after a three-space indent and an 11-character label field.
HEX_LINE = re.compile(r"^ {3}(?:\S.{10}| {11}) ((?:[0-9a-f]{2})+)(?:\s+(?:\|.*\||#.*))?\s*$")

LMS_H10, LMOTS_W4 = 6, 3
LMS_H5, LMOTS_W8 = 5, 4
PK_BYTES = 4 + 4 + 16 + 32


def lms_sig_bytes(h, p):
    return 4 + (4 + 32 + p * 32) + 4 + h * 32


def u32(b, off=0):
    return int.from_bytes(b[off : off + 4], "big")


def section(text, title, next_title):
    start = text.index(f"   {title}\n")
    return text[start : text.index(next_title, start)]


def hex_bytes(block):
    return bytes.fromhex("".join(m.group(1) for line in block.splitlines() if (m := HEX_LINE.match(line))))


def main():
    raw = urllib.request.urlopen(RFC_URL, timeout=30).read()
    digest = hashlib.sha256(raw).hexdigest()
    print(f"{RFC_URL} sha256={digest}")
    if digest != RFC_SHA256:
        sys.exit(f"RFC text hash mismatch, expected {RFC_SHA256}")
    text = raw.decode("ascii")

    private = hex_bytes(section(text, "Test Case 2 Private Key", "Second level LMS tree"))
    hss_pub = hex_bytes(section(text, "Test Case 2 Public Key", "Test Case 2 Message"))
    message = hex_bytes(section(text, "Test Case 2 Message", "Test Case 2 Signature"))
    hss_sig = hex_bytes(section(text, "Test Case 2 Signature", "Acknowledgements"))

    seed, I = private[:32], private[32:]
    assert len(I) == 16

    assert u32(hss_pub) == 2 and len(hss_pub) == 4 + PK_BYTES
    top_pub = hss_pub[4:]
    assert (u32(top_pub, 0), u32(top_pub, 4)) == (LMS_H10, LMOTS_W4)
    assert top_pub[8:24] == I

    assert u32(hss_sig) == 1, "Nspk"
    top_len = lms_sig_bytes(10, 67)
    top_sig = hss_sig[4 : 4 + top_len]
    level2_pub = hss_sig[4 + top_len : 4 + top_len + PK_BYTES]
    final_sig = hss_sig[4 + top_len + PK_BYTES :]
    assert u32(top_sig, 4) == LMOTS_W4 and u32(top_sig, 4 + 4 + 32 + 67 * 32) == LMS_H10
    assert (u32(level2_pub, 0), u32(level2_pub, 4)) == (LMS_H5, LMOTS_W8)
    assert len(final_sig) == lms_sig_bytes(5, 34) and u32(final_sig, 4) == LMOTS_W8
    assert message.endswith(b"people.\n")

    hx = lambda b: "0x" + b.hex()
    vectors = [
        {
            "name": "rfc8554-tc2-top",
            "publicKey": hx(top_pub),
            "message": hx(level2_pub),
            "signature": hx(top_sig),
            "valid": True,
            "q": u32(top_sig),
        }
    ]
    key = {"seed": hx(seed), "I": hx(I), "publicKey": hx(top_pub)}

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "rfc8554-tc2.json").write_text(json.dumps(vectors, indent=2) + "\n")
    (OUT_DIR / "rfc8554-tc2-key.json").write_text(json.dumps(key, indent=2) + "\n")
    print(f"wrote {OUT_DIR / 'rfc8554-tc2.json'} (q={u32(top_sig)}) and rfc8554-tc2-key.json")


if __name__ == "__main__":
    main()
