#!/usr/bin/env python3
"""Writes the hub spec's `verify_head` test vectors (docs/specs/hub/v1.md, rules 4 to 6) into docs/specs/hub/v1.vectors.json, apart from the crypto core.

    python crypto/vectorgen/hub.py           replace the file's verify_head cases, then run `pnpm format`
    python crypto/vectorgen/hub.py --check   exit 1 if the committed file's verify_head cases differ from what this writes

The file's other cases (check_entry, check_index) are written by hand with the spec and are kept as they are. A head is built and signed here with
test keys only (the SHA-256 of a label, never a key anyone holds), and each case's expected outcome is worked out by this file's own reading of
rule 6 from the head's bytes: its canonical CBOR is decoded here, its signature checked with pyca/cryptography's Ed25519 and rule 14's edges
left to the core's own tests. Run it in the virtual environment crypto_objects.py describes.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any

try:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ed25519
except ImportError:
    raise SystemExit("needs pyca/cryptography: pip install --require-hashes --only-binary :all: -r crypto/vectorgen/requirements.txt") from None

ROOT = Path(__file__).resolve().parents[2]
VECTOR_FILE = ROOT / "docs" / "specs" / "hub" / "v1.vectors.json"
OPERATION = "verify_head"

Value = Any

MAX_INT = 2**53 - 1
DAY = 86_400_000
SKEW = 300_000
LIFE = 30 * DAY
LIMIT = 2048
NOW = 1_790_000_000_000


class Refused(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


# Canonical CBOR (the crypto objects spec's profile, rules 1 to 9) for the values a head holds: integers, bytes, text, arrays and maps.


def cbor_head(major: int, argument: int) -> bytes:
    if argument < 24:
        return bytes([major << 5 | argument])
    for info, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if argument < 256**size:
            return bytes([major << 5 | info]) + argument.to_bytes(size, "big")
    raise ValueError("argument too large")


def cbor(value: Value) -> bytes:
    if isinstance(value, bool):
        raise TypeError("a head holds no boolean")
    if isinstance(value, int):
        assert 0 <= value <= MAX_INT
        return cbor_head(0, value)
    if isinstance(value, bytes):
        return cbor_head(2, len(value)) + value
    if isinstance(value, str):
        data = value.encode("utf-8")
        return cbor_head(3, len(data)) + data
    if isinstance(value, list):
        return cbor_head(4, len(value)) + b"".join(cbor(item) for item in value)
    if isinstance(value, dict):
        pairs = sorted((cbor(key), cbor(item)) for key, item in value.items())
        return cbor_head(5, len(pairs)) + b"".join(key + item for key, item in pairs)
    raise TypeError(f"not a value this file encodes: {value!r}")


def read(data: bytes, at: int = 0) -> tuple[Value, int]:
    """One value of the subset above, shortest-form heads only; anything else is malformed."""
    first = data[at]
    major, info = first >> 5, first & 31
    at += 1
    if info < 24:
        argument = info
    elif info in (24, 25, 26, 27):
        size = 1 << (info - 24)
        argument = int.from_bytes(data[at : at + size], "big")
        at += size
    else:
        raise ValueError("unsupported head")
    if major == 0:
        return argument, at
    if major in (2, 3):
        chunk = data[at : at + argument]
        assert len(chunk) == argument
        return (chunk if major == 2 else chunk.decode("utf-8")), at + argument
    if major == 4:
        items = []
        for _ in range(argument):
            item, at = read(data, at)
            items.append(item)
        return items, at
    if major == 5:
        pairs = {}
        for _ in range(argument):
            key, at = read(data, at)
            pairs[key], at = read(data, at)
        return pairs, at
    raise ValueError("unsupported type")


def sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def key_id(public: bytes) -> bytes:
    return sha256(cbor(["sylo/v1/key-id", "ed25519", public]))


def signed_input(body: bytes) -> bytes:
    return cbor(["sylo/v1/signed", body])


class TestKey:
    """An Ed25519 key from a label, for these vectors only."""

    def __init__(self, label: str, generation: int) -> None:
        self.private = ed25519.Ed25519PrivateKey.from_private_bytes(sha256(f"hub test key {label}".encode()))
        self.public = self.private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        self.kid = key_id(self.public)
        self.generation = generation

    def pinned(self) -> dict[str, Value]:
        return {"kid": self.kid, "pk": self.public, "generation": self.generation}


def body_of(key: TestKey, **members: Value) -> dict[str, Value]:
    body: dict[str, Value] = {
        "v": 1,
        "type": "hub-head",
        "env": "staging",
        "seq": 5,
        "issued": NOW - DAY,
        "expires": NOW + 29 * DAY,
        "index": sha256(b"hub test index"),
        "by": key.kid,
    }
    for name, item in members.items():
        if item is None:
            del body[name]
        else:
            body[name] = item
    return body


def sign(key: TestKey, body: dict[str, Value]) -> bytes:
    inner = cbor(body)
    return cbor({"body": inner, "sig": key.private.sign(signed_input(inner))})


def sign_body_bytes(key: TestKey, inner: bytes) -> bytes:
    return cbor({"body": inner, "sig": key.private.sign(signed_input(inner))})


# This file's reading of rule 6, from the head's bytes.


def verify(head: bytes, keys: list[dict[str, Value]], env: str, generation: int, seq: int, held: bytes | None, now: int) -> dict[str, Value]:
    if len(head) > LIMIT:
        raise Refused("too_large")
    try:
        outer, used = read(head)
        assert used == len(head) and isinstance(outer, dict)
    except (AssertionError, ValueError, IndexError, UnicodeDecodeError):
        raise Refused("malformed") from None
    if cbor(outer) != head:
        # Decoded whole, so it is not malformed: it has a head longer than needed or keys out of order (the crypto objects spec, rule 7).
        raise Refused("non_canonical")
    if set(outer) != {"body", "sig"} or not isinstance(outer["body"], bytes) or not isinstance(outer["sig"], bytes) or len(outer["sig"]) != 64:
        raise Refused("invalid_object")
    body, used = read(outer["body"])
    assert used == len(outer["body"]) and isinstance(body, dict) and cbor(body) == outer["body"]
    if body.get("v") != 1:
        raise Refused("unsupported_version")
    if body.get("type") != "hub-head":
        raise Refused("wrong_type")
    required = {"v", "type", "env", "seq", "issued", "expires", "index", "by"}
    ints_ok = all(isinstance(body.get(name), int) for name in ("seq", "issued", "expires"))
    shape = (
        required <= set(body) <= required | {"ext"}
        and body["env"] in ("production", "staging")
        and ints_ok
        and 1 <= body["seq"] <= MAX_INT
        and 0 <= body["issued"] <= MAX_INT
        and 0 <= body["expires"] <= MAX_INT
        and isinstance(body["index"], bytes)
        and len(body["index"]) == 32
        and isinstance(body["by"], bytes)
        and len(body["by"]) == 32
        and (("ext" not in body) or (isinstance(body["ext"], dict) and 1 <= len(body["ext"]) <= 16))
    )
    if not shape:
        raise Refused("invalid_object")
    if any(name.startswith("!") for name in body.get("ext", {})):
        raise Refused("unknown_critical_extension")
    if body["env"] != env:
        raise Refused("wrong_env")
    pinned = next((key for key in keys if key["kid"] == body["by"]), None)
    if pinned is None:
        raise Refused("unknown_key")
    try:
        ed25519.Ed25519PublicKey.from_public_bytes(pinned["pk"]).verify(outer["sig"], signed_input(outer["body"]))
    except InvalidSignature:
        raise Refused("bad_signature") from None
    if body["expires"] <= body["issued"] or body["expires"] - body["issued"] > LIFE:
        raise Refused("invalid_object")
    ours = (pinned.get("generation", 0), body["seq"])
    if ours < (generation, seq) or (ours == (generation, seq) and held != head):
        raise Refused("rolled_back")
    if body["issued"] > now + SKEW:
        raise Refused("not_yet_valid")
    if body["expires"] <= now:
        raise Refused("expired")
    return {"generation": ours[0], "seq": ours[1], "index": body["index"], "expires": body["expires"]}


def vector(value: Value) -> Value:
    if isinstance(value, bytes):
        return {"hex": value.hex()}
    if isinstance(value, dict):
        return {key: vector(item) for key, item in value.items()}
    if isinstance(value, list):
        return [vector(item) for item in value]
    return value


class Cases:
    def __init__(self) -> None:
        self.cases: list[dict[str, Value]] = []

    def add(
        self,
        case_id: str,
        description: str,
        head: bytes,
        keys: list[TestKey],
        *,
        env: str = "staging",
        generation: int | None = None,
        seq: int = 0,
        held: bytes | None = None,
        now: int = NOW,
        refused: str | None = None,
    ) -> None:
        pinned = [key.pinned() for key in keys]
        inputs: dict[str, Value] = {"head": head, "keys": pinned, "env": env, "seq": seq, "now": now}
        if generation is not None:
            inputs["generation"] = generation
        if held is not None:
            inputs["held"] = held
        try:
            outcome = verify(head, pinned, env, generation or 0, seq, held, now)
            result: dict[str, Value] = {"expected": outcome}
            assert refused is None, f"{case_id}: expected {refused}, got a pass"
        except Refused as error:
            assert error.code == refused, f"{case_id}: expected {refused}, got {error.code}"
            result = {"error": error.code}
        self.cases.append({"id": case_id, "description": description, "operation": OPERATION, "inputs": vector(inputs), **vector(result)})


def forged_unknown(pinned_for: TestKey, signer: TestKey) -> bytes:
    """A head that names a key the reader doesn't pin (`signer`'s), signed by another (`pinned_for`'s): neither check can pass."""
    return sign(pinned_for, body_of(signer))


def build() -> list[dict[str, Value]]:
    first, second, other = TestKey("one", 1), TestKey("two", 2), TestKey("other", 1)
    cases = Cases()
    good = sign(first, body_of(first))
    cases.add("head-valid", "A head signed by the pinned key, from a reader that accepted none (rule 6)", good, [first])
    cases.add("head-valid-second-key", "A head signed by the second of two pinned keys, which has the newer generation", sign(second, body_of(second, seq=1)), [first, second], generation=1, seq=9)
    cases.add("head-seq-equal-same-bytes", "The head the reader already holds, byte for byte, changes nothing", good, [first], generation=1, seq=5, held=good)
    cases.add("head-seq-higher", "A head with a higher seq than the one accepted before", good, [first], generation=1, seq=4)
    cases.add("head-rolled-back-seq", "A head with a lower seq than the one accepted before, by the same key", good, [first], generation=1, seq=6, refused="rolled_back")
    again = sign(first, body_of(first, issued=NOW - DAY + 1))
    cases.add("head-same-seq-other-bytes", "A head with the same generation and seq as the one held but other bytes", again, [first], generation=1, seq=5, held=good, refused="rolled_back")
    cases.add("head-newer-generation-beats-seq", "A key of a newer generation undoes a stolen key's huge seq", sign(second, body_of(second, seq=1)), [first, second], generation=1, seq=9_000_000)
    cases.add("head-older-generation-after-newer", "A head of an older generation, whatever its seq, after one of a newer one", sign(first, body_of(first, seq=9_000_000)), [first, second], generation=2, seq=1, refused="rolled_back")
    cases.add("head-wrong-env", "A head for production read by a staging reader", sign(first, body_of(first, env="production")), [first], refused="wrong_env")
    cases.add("head-reader-is-production", "A staging head read by a production reader", good, [first], env="production", refused="wrong_env")
    cases.add("head-unknown-key", "A head signed by a key the reader doesn't pin", sign(other, body_of(other)), [first], refused="unknown_key")
    cases.add("head-no-keys", "A reader that pins no key", good, [], refused="unknown_key")
    forged = sign(other, body_of(first))
    cases.add("head-bad-signature", "A head that names the pinned key but is signed by another", forged, [first], refused="bad_signature")
    flipped = bytearray(good)
    flipped[-1] ^= 1
    cases.add("head-bad-signature-flipped-bit", "A head whose signature has one bit flipped", bytes(flipped), [first], refused="bad_signature")
    cases.add("head-life-zero", "A head that expires when it was issued", sign(first, body_of(first, issued=NOW, expires=NOW)), [first], refused="invalid_object")
    cases.add("head-life-too-long", "A head that expires more than 30 days after it was issued", sign(first, body_of(first, issued=NOW - DAY, expires=NOW - DAY + LIFE + 1)), [first], refused="invalid_object")
    cases.add("head-life-30-days", "A head that expires exactly 30 days after it was issued", sign(first, body_of(first, issued=NOW - DAY, expires=NOW - DAY + LIFE)), [first])
    cases.add("head-not-yet-valid", "A head issued more than 5 minutes after the reader's clock", sign(first, body_of(first, issued=NOW + SKEW + 1, expires=NOW + DAY)), [first], refused="not_yet_valid")
    cases.add("head-skew-edge", "A head issued exactly 5 minutes after the reader's clock", sign(first, body_of(first, issued=NOW + SKEW, expires=NOW + DAY)), [first])
    cases.add("head-expired", "A head whose expires is the reader's clock", sign(first, body_of(first, issued=NOW - DAY, expires=NOW)), [first], refused="expired")
    cases.add("head-last-millisecond", "A head that expires one millisecond after the reader's clock", sign(first, body_of(first, issued=NOW - DAY, expires=NOW + 1)), [first])
    cases.add("head-version-2", "A head whose v isn't 1", sign(first, body_of(first, v=2)), [first], refused="unsupported_version")
    cases.add("head-wrong-type", "A signed object of another type", sign(first, body_of(first, type="receipt")), [first], refused="wrong_type")
    cases.add("head-extra-member", "A member the head doesn't list", sign(first, body_of(first, extra=1)), [first], refused="invalid_object")
    cases.add("head-missing-index", "A head with no index", sign(first, body_of(first, index=None)), [first], refused="invalid_object")
    cases.add("head-seq-zero", "A head whose seq is 0", sign(first, body_of(first, seq=0)), [first], refused="invalid_object")
    cases.add("head-critical-extension", "A head with a critical extension the reader doesn't know", sign(first, body_of(first, ext={"!later": 1})), [first], refused="unknown_critical_extension")
    cases.add("head-quiet-extension", "A head with a non-critical extension the reader ignores", sign(first, body_of(first, ext={"later": 1})), [first])
    cases.add("head-seq-equal-no-held", "The same generation and seq as the one accepted before, with no held head to compare the bytes with, is not told to be the same", good, [first], generation=1, seq=5, refused="rolled_back")
    cases.add("head-trailing-byte", "A head with a byte after it", good + b"\x00", [first], refused="malformed")
    cases.add("head-truncated", "A head cut short", good[:-1], [first], refused="malformed")
    unsorted = bytearray(cbor_head(5, 2))
    inner = cbor(body_of(first))
    unsorted += cbor("body") + cbor(inner) + cbor("sig") + cbor(first.private.sign(signed_input(inner)))
    cases.add("head-keys-out-of-order", "A head whose two members are in the wrong order", bytes(unsorted), [first], refused="non_canonical")
    cases.add("head-order-env-before-key", "A head for another environment, signed by a key the reader doesn't pin: the environment is refused first", sign(other, body_of(other, env="production")), [first], refused="wrong_env")
    cases.add("head-order-key-before-signature", "A head naming a key the reader doesn't pin, with a bad signature: the key is refused first", forged_unknown(first, other), [first], refused="unknown_key")
    cases.add("head-order-signature-before-life", "A head with a bad signature and a life over 30 days: the signature is refused first", sign(other, body_of(first, issued=NOW - DAY, expires=NOW - DAY + LIFE + 1)), [first], refused="bad_signature")
    cases.add("head-order-life-before-rollback", "A head with a life over 30 days and a seq below the floor: the life is refused first", sign(first, body_of(first, issued=NOW - DAY, expires=NOW - DAY + LIFE + 1)), [first], generation=1, seq=6, refused="invalid_object")
    cases.add("head-order-rollback-before-skew", "A head issued in the future with a seq below the floor: the rollback is refused first", sign(first, body_of(first, issued=NOW + DAY, expires=NOW + 2 * DAY)), [first], generation=1, seq=6, refused="rolled_back")
    cases.add("head-order-rollback-before-expiry", "An expired head with a seq below the floor: the rollback is refused first", sign(first, body_of(first, issued=NOW - 2 * DAY, expires=NOW - DAY)), [first], generation=1, seq=6, refused="rolled_back")
    cases.add("head-too-large", "A head over 2048 bytes", sign(first, body_of(first, ext={"pad": "x" * 2100})), [first], refused="too_large")
    return cases.cases


def render(document: dict[str, Value]) -> str:
    return json.dumps(document, indent=2, ensure_ascii=True) + "\n"


def merged() -> dict[str, Value]:
    document = json.loads(VECTOR_FILE.read_text(encoding="utf-8"))
    document["cases"] = [case for case in document["cases"] if case["operation"] != OPERATION] + build()
    return document


def same(left: Value, right: Value) -> bool:
    """Equality of decoded values that tells booleans from integers, unlike Python's ==."""
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(same(left[key], right[key]) for key in left)
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(same(a, b) for a, b in zip(left, right, strict=True))
    return type(left) is type(right) and left == right


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="compare with the committed file instead of writing it")
    args = parser.parse_args()
    document = merged()
    if args.check:
        committed = json.loads(VECTOR_FILE.read_text(encoding="utf-8"))
        if not same(committed, document):
            print(f"{VECTOR_FILE.name} differs from what {Path(__file__).name} writes; run it, then pnpm format", file=sys.stderr)
            return 1
        print(f"{VECTOR_FILE.name}: {len(document['cases'])} cases, verify_head as written")
        return 0
    VECTOR_FILE.write_text(render(document), encoding="utf-8", newline="\n")
    print(f"wrote {len(document['cases'])} cases to {VECTOR_FILE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
