"""Ask pyhsslms for its verdict on every vector fixture and compare with `valid`.

Run: tools/vectors/.venv/bin/python -I tools/vectors/check_pyhsslms.py
"""

import json
import sys
from pathlib import Path

import pyhsslms

VECTOR_DIR = Path(__file__).resolve().parents[2] / "contracts" / "test" / "vectors"
FILES = ["rfc8554-tc2.json", "pyhsslms.json", "ts-signer.json", "negative.json"]

# pyhsslms 2.0.0 accepts these although RFC 8554 requires INVALID.
PYHSSLMS_LENIENT = {
    "pk-extended": "ignores trailing public key bytes (Algorithm 6, step 2d)",
    "pk-flip-ots-type": "does not match the signature's OTS type to the public key's (Algorithm 6a, step 2c)",
}


def pyhsslms_accepts(v):
    try:
        pub = pyhsslms.LmsPublicKey.deserialize(bytes.fromhex(v["publicKey"][2:]))
        return pub.verify(bytes.fromhex(v["message"][2:]), bytes.fromhex(v["signature"][2:]))
    except Exception:
        return False


def main():
    disagreements = []
    for file in FILES:
        vectors = json.loads((VECTOR_DIR / file).read_text())
        agreed = 0
        for v in vectors:
            if pyhsslms_accepts(v) == v["valid"]:
                agreed += 1
                continue
            mutation = v["name"].rsplit("/", 1)[-1]
            if not v["valid"] and mutation in PYHSSLMS_LENIENT:
                print(f"known pyhsslms leniency: {v['name']}: {PYHSSLMS_LENIENT[mutation]}")
            else:
                disagreements.append(f"{file}: {v['name']} expected valid={v['valid']}")
        print(f"{file}: pyhsslms agrees on {agreed}/{len(vectors)}")
    for d in disagreements:
        print("DISAGREE", d)
    sys.exit(1 if disagreements else 0)


if __name__ == "__main__":
    main()
