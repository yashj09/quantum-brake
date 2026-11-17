"""Sign LMS vectors with pyhsslms, an independent RFC 8554 implementation.

Generates a one-level HSS key with LMS_SHA256_M32_H10 / LMOTS_SHA256_N32_W4,
signs one message per leaf from q=0 to q=1023 in order, keeps 20 of them,
and strips the HSS wrapper (L=1 public key prefix, Nspk=0 signature prefix)
to get raw LMS public keys and signatures. C is random inside pyhsslms, so
each run produces a different (equally valid) fixture.

Setup: python3 -m venv tools/vectors/.venv
       tools/vectors/.venv/bin/pip install -r tools/vectors/requirements.txt
Run:   tools/vectors/.venv/bin/python -I tools/vectors/gen_pyhsslms.py
"""

import json
from pathlib import Path

import pyhsslms

OUT = Path(__file__).resolve().parents[2] / "contracts" / "test" / "vectors" / "pyhsslms.json"
KEPT = [0, 1, 2, 3, 7, 31, 100, 127, 255, 256, 400, 511, 512, 640, 777, 900, 1000, 1021, 1022, 1023]


def message_for(q):
    if q == 0:
        return b""
    if q == 1:
        return bytes(range(256)) * 2
    return f"pyhsslms vector, leaf {q}".encode()


def main():
    key = pyhsslms.HssPrivateKey(
        levels=1, lms_type=pyhsslms.lms_sha256_m32_h10, lmots_type=pyhsslms.lmots_sha256_n32_w4
    )
    hss_pub = key.publicKey()
    pub_bytes = hss_pub.serialize()
    assert pub_bytes[:4] == (1).to_bytes(4, "big")
    lms_pub = pub_bytes[4:]
    assert len(lms_pub) == 56

    vectors = []
    for q in range(1024):
        message = message_for(q)
        hss_sig = key.sign(message)
        if q not in KEPT:
            continue
        assert hss_pub.verify(message, hss_sig), f"pyhsslms rejected its own signature at q={q}"
        assert hss_sig[:4] == (0).to_bytes(4, "big")
        lms_sig = hss_sig[4:]
        assert len(lms_sig) == 2508 and int.from_bytes(lms_sig[:4], "big") == q
        vectors.append(
            {
                "name": f"pyhsslms-q{q}",
                "publicKey": "0x" + lms_pub.hex(),
                "message": "0x" + message.hex(),
                "signature": "0x" + lms_sig.hex(),
                "valid": True,
                "q": q,
            }
        )

    assert [v["q"] for v in vectors] == KEPT
    OUT.write_text(json.dumps(vectors, indent=2) + "\n")
    print(f"pyhsslms {pyhsslms.__version__}: wrote {len(vectors)} vectors to {OUT}")


if __name__ == "__main__":
    main()
