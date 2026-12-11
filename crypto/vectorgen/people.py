#!/usr/bin/env python3
"""Writes the people spec's test vectors (docs/specs/people/v1.md) from the spec's text, apart from the code that runs them.

    python crypto/vectorgen/people.py           write docs/specs/people/v1.vectors.json, then run `pnpm format`
    python crypto/vectorgen/people.py --check   exit 1 if the committed file's cases differ from what this writes

Expected outputs are never written by hand: each case states its inputs and, for a refusal, the code it means to reach, and this file's own
implementation of the spec computes the outputs and confirms the code. It uses only Python's standard library: HKDF is its own, checked against
RFC 5869's test case 3 (no salt) before anything is written. CI runs `--check`, and packages/vectors/src/people.test.ts checks every case again
with Node's own HKDF and HMAC.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import re
import sys
from pathlib import Path
from typing import Any

SPEC = "people"
VERSION = "1.0"
ROOT = Path(__file__).resolve().parents[2]
VECTOR_FILE = ROOT / "docs" / "specs" / SPEC / "v1.vectors.json"

Value = Any

PRODUCTION_HOST = "link.sylo.im"
STAGING_HOST = "link.staging.sylo.im"
ID_BYTES = 16
SECRET_BYTES = 32
ACCOUNT_BYTES = 32
MAC_BYTES = 32


class Refused(Exception):
    def __init__(self, code: str, why: str) -> None:
        super().__init__(f"{code}: {why}")
        self.code = code


def require(condition: bool, code: str, why: str) -> None:
    if not condition:
        raise Refused(code, why)


# Canonical CBOR, the crypto objects spec's profile (its rules 1 to 9): the encoder alone, for tagged inputs of text and bytes.


def head(major: int, argument: int) -> bytes:
    if argument < 24:
        return bytes([major << 5 | argument])
    if argument < 256:
        return bytes([major << 5 | 24, argument])
    if argument < 65536:
        return bytes([major << 5 | 25]) + argument.to_bytes(2, "big")
    return bytes([major << 5 | 26]) + argument.to_bytes(4, "big")


def cbor(value: Value) -> bytes:
    if isinstance(value, bytes):
        return head(2, len(value)) + value
    if isinstance(value, str):
        encoded = value.encode("utf-8")
        return head(3, len(encoded)) + encoded
    if isinstance(value, list):
        return head(4, len(value)) + b"".join(cbor(item) for item in value)
    raise TypeError(f"no CBOR for {type(value).__name__} here")


def tagged(tag: str, *items: Value) -> bytes:
    """T(tag, a, b, ...): CBOR of the array [tag, a, b, ...] (the crypto objects spec's rule 10)."""
    return cbor([tag, *items])


def sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def hkdf_expand(prk: bytes, info: bytes, length: int) -> bytes:
    out, block, counter = b"", b"", 1
    while len(out) < length:
        block = hmac.new(prk, block + info + bytes([counter]), hashlib.sha256).digest()
        out += block
        counter += 1
    return out[:length]


def hkdf(ikm: bytes, info: bytes, length: int = 32) -> bytes:
    """HKDF-SHA-256 with no salt (the crypto objects spec's Terms): RFC 5869 takes a missing salt as HashLen zero bytes."""
    return hkdf_expand(hmac.new(bytes(32), ikm, hashlib.sha256).digest(), info, length)


def check_hkdf() -> None:
    """RFC 5869, appendix A.3: SHA-256 with no salt and no info."""
    okm = hkdf(bytes([0x0B] * 22), b"", 42)
    expected = "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8"
    if okm.hex() != expected:
        raise SystemExit("HKDF does not match RFC 5869's test case 3")


# base64url without padding (the base64url spec): canonical only.


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


B64U_TEXT = re.compile(r"^[A-Za-z0-9_-]*$")


def from_b64u(text: str, size: int) -> bytes:
    require(B64U_TEXT.fullmatch(text) is not None, "malformed_invite", "not base64url text")
    require(len(text) == (size * 8 + 5) // 6, "malformed_invite", f"not {size} bytes of base64url")
    data = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    require(len(data) == size and b64u(data) == text, "malformed_invite", "not the canonical text of its bytes")
    return data


# The people spec: rules 21 to 29.


def write_invite_link(host: str, invite: bytes, secret: bytes, inviter: bytes) -> str:
    require(len(invite) == ID_BYTES, "malformed_invite", "an invite id is 16 bytes")
    require(len(secret) == SECRET_BYTES, "malformed_invite", "a secret is 32 bytes")
    require(len(inviter) == ACCOUNT_BYTES, "malformed_invite", "an account id is 32 bytes")
    return f"https://{host}/i#1.{b64u(invite)}.{b64u(secret)}.{b64u(inviter)}"


VERSION_TEXT = re.compile(r"^[1-9][0-9]{0,8}$")


def read_invite_link(url: str, link_host: str) -> dict[str, Value]:
    person = f"https://{link_host}/i#"
    group = f"https://{link_host}/g#"
    if url.startswith(group):
        raise Refused("groups_not_yet", "a group link is reserved")
    require(url.startswith(person), "not_an_invite_link", "not this build's invite link form")
    parts = url[len(person) :].split(".")
    if VERSION_TEXT.fullmatch(parts[0]) is not None and parts[0] != "1":
        raise Refused("unknown_invite_version", "a later version's link")
    require(parts[0] == "1", "malformed_invite", "no version 1")
    require(len(parts) == 4, "malformed_invite", "not four parts")
    return {
        "kind": "person",
        "invite": from_b64u(parts[1], ID_BYTES),
        "secret": from_b64u(parts[2], SECRET_BYTES),
        "inviter": from_b64u(parts[3], ACCOUNT_BYTES),
    }


def sizes(secret: bytes, inviter: bytes, invite: bytes) -> None:
    require(len(secret) == SECRET_BYTES, "malformed_invite", "a secret is 32 bytes")
    require(len(inviter) == ACCOUNT_BYTES, "malformed_invite", "an account id is 32 bytes")
    require(len(invite) == ID_BYTES, "malformed_invite", "an invite id is 16 bytes")


def invite_keys(secret: bytes, inviter: bytes, invite: bytes) -> dict[str, bytes]:
    sizes(secret, inviter, invite)
    lookup_key = hkdf(secret, tagged("sylo/v1/invite-lookup", inviter, invite))
    return {
        "lookup_key": lookup_key,
        "lookup": sha256(tagged("sylo/v1/invite-lookup-hash", lookup_key)),
        "mac_key": hkdf(secret, tagged("sylo/v1/invite-mac", inviter, invite)),
    }


def join_message(inviter: bytes, invite: bytes, redeemer: bytes) -> bytes:
    return tagged("sylo/v1/invite-join", inviter, invite, redeemer)


def join_proof(secret: bytes, inviter: bytes, invite: bytes, redeemer: bytes) -> bytes:
    sizes(secret, inviter, invite)
    require(len(redeemer) == ACCOUNT_BYTES, "malformed_invite", "an account id is 32 bytes")
    mac_key = invite_keys(secret, inviter, invite)["mac_key"]
    return hmac.new(mac_key, join_message(inviter, invite, redeemer), hashlib.sha256).digest()


def check_join_proof(secret: bytes, inviter: bytes, invite: bytes, redeemer: bytes, mac: bytes) -> dict[str, Value]:
    sizes(secret, inviter, invite)
    require(len(redeemer) == ACCOUNT_BYTES, "malformed_invite", "an account id is 32 bytes")
    require(len(mac) == MAC_BYTES, "bad_join_proof", "a join proof's MAC is 32 bytes")
    require(hmac.compare_digest(join_proof(secret, inviter, invite, redeemer), mac), "bad_join_proof", "the MAC does not verify")
    return {"valid": True}


# The cases. Every input is made from a fixed label, so the file holds no real account, link or person.


def fixed(label: str, size: int) -> bytes:
    out = b""
    counter = 0
    while len(out) < size:
        out += sha256(f"people vector: {label} {counter}".encode())
        counter += 1
    return out[:size]


INVITE = fixed("invite id", ID_BYTES)
SECRET = fixed("invite secret", SECRET_BYTES)
INVITER = fixed("inviter account", ACCOUNT_BYTES)
REDEEMER = fixed("redeemer account", ACCOUNT_BYTES)
OTHER_INVITE = fixed("another invite id", ID_BYTES)
OTHER_REDEEMER = fixed("another redeemer account", ACCOUNT_BYTES)


def edited(account: bytes) -> bytes:
    """An inviter's account id with one character of its text changed: the first, moved one place along the alphabet."""
    text = b64u(account)
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    changed = alphabet[(alphabet.index(text[0]) + 1) % 64] + text[1:]
    return from_b64u(changed, ACCOUNT_BYTES)


EDITED_INVITER = edited(INVITER)
LINK = write_invite_link(PRODUCTION_HOST, INVITE, SECRET, INVITER)
FRAGMENT = LINK.split("#", 1)[1]


def hexed(value: Value) -> Value:
    if isinstance(value, bytes):
        return {"hex": value.hex()}
    if isinstance(value, dict):
        return {key: hexed(item) for key, item in value.items()}
    return value


def flip(data: bytes, index: int) -> bytes:
    changed = bytearray(data)
    changed[index] ^= 0x01
    return bytes(changed)


OPERATIONS = {
    "write_invite_link": lambda i: {"url": write_invite_link(i["host"], i["invite"], i["secret"], i["inviter"])},
    "read_invite_link": lambda i: read_invite_link(i["url"], i["link_host"]),
    "invite_keys": lambda i: invite_keys(i["secret"], i["inviter"], i["invite"]),
    "join_proof": lambda i: {"mac": join_proof(i["secret"], i["inviter"], i["invite"], i["redeemer"])},
    "check_join_proof": lambda i: check_join_proof(i["secret"], i["inviter"], i["invite"], i["redeemer"], i["mac"]),
}


def case(case_id: str, description: str, operation: str, inputs: dict[str, Value], error: str | None = None) -> dict[str, Value]:
    try:
        outputs = OPERATIONS[operation](inputs)
    except Refused as refusal:
        if error != refusal.code:
            raise SystemExit(f"{case_id}: refused {refusal.code}, meant {error}") from refusal
        return {"id": case_id, "description": description, "operation": operation, "inputs": hexed(inputs), "error": error}
    if error is not None:
        raise SystemExit(f"{case_id}: accepted, meant {error}")
    return {"id": case_id, "description": description, "operation": operation, "inputs": hexed(inputs), "expected": hexed(outputs)}


def link_with(fragment: str, host: str = PRODUCTION_HOST, path: str = "/i") -> str:
    return f"https://{host}{path}#{fragment}"


def parts_with(index: int, text: str) -> str:
    parts = FRAGMENT.split(".")
    parts[index] = text
    return ".".join(parts)


def build() -> dict[str, Value]:
    check_hkdf()
    proof = join_proof(SECRET, INVITER, INVITE, REDEEMER)
    edited_proof = join_proof(SECRET, EDITED_INVITER, INVITE, REDEEMER)
    id_text = b64u(INVITE)
    loose_id = id_text[:-1] + {"A": "B", "Q": "R", "g": "h", "w": "x"}[id_text[-1]]
    write = {"host": PRODUCTION_HOST, "invite": INVITE, "secret": SECRET, "inviter": INVITER}
    keys = {"secret": SECRET, "inviter": INVITER, "invite": INVITE}
    join = {**keys, "redeemer": REDEEMER}
    cases = [
        case("write-person-link", "A person's invite link: the version, the id, the secret and the inviter in the fragment", "write_invite_link", write),
        case(
            "write-staging-link",
            "The same invite on staging's link host",
            "write_invite_link",
            {**write, "host": STAGING_HOST},
        ),
        case("write-short-secret", "A secret of 31 bytes is refused", "write_invite_link", {**write, "secret": SECRET[:31]}, "malformed_invite"),
        case("write-long-id", "An invite id of 17 bytes is refused", "write_invite_link", {**write, "invite": INVITE + b"\x00"}, "malformed_invite"),
        case(
            "write-short-inviter",
            "An inviter of 31 bytes is refused",
            "write_invite_link",
            {**write, "inviter": INVITER[:31]},
            "malformed_invite",
        ),
        case("read-person-link", "A person's invite link reads back as written", "read_invite_link", {"url": LINK, "link_host": PRODUCTION_HOST}),
        case(
            "read-staging-link",
            "A staging build reads a staging link",
            "read_invite_link",
            {"url": link_with(FRAGMENT, STAGING_HOST), "link_host": STAGING_HOST},
        ),
        case(
            "read-other-environment",
            "A staging link is not a production build's invite link",
            "read_invite_link",
            {"url": link_with(FRAGMENT, STAGING_HOST), "link_host": PRODUCTION_HOST},
            "not_an_invite_link",
        ),
        case(
            "read-pairing-path",
            "The pairing path is not an invite link",
            "read_invite_link",
            {"url": link_with(FRAGMENT, path="/p"), "link_host": PRODUCTION_HOST},
            "not_an_invite_link",
        ),
        case(
            "read-query",
            "A query before the fragment is refused",
            "read_invite_link",
            {"url": link_with(FRAGMENT, path="/i?from=x"), "link_host": PRODUCTION_HOST},
            "not_an_invite_link",
        ),
        case(
            "read-trailing-slash",
            "A trailing slash on the path is refused",
            "read_invite_link",
            {"url": link_with(FRAGMENT, path="/i/"), "link_host": PRODUCTION_HOST},
            "not_an_invite_link",
        ),
        case(
            "read-port",
            "A port on the host is refused",
            "read_invite_link",
            {"url": link_with(FRAGMENT, host=f"{PRODUCTION_HOST}:443"), "link_host": PRODUCTION_HOST},
            "not_an_invite_link",
        ),
        case(
            "read-upper-case-host",
            "A host in upper case is refused",
            "read_invite_link",
            {"url": link_with(FRAGMENT, host=PRODUCTION_HOST.upper()), "link_host": PRODUCTION_HOST},
            "not_an_invite_link",
        ),
        case(
            "read-http",
            "A link over http is refused",
            "read_invite_link",
            {"url": LINK.replace("https://", "http://", 1), "link_host": PRODUCTION_HOST},
            "not_an_invite_link",
        ),
        case(
            "read-no-fragment",
            "The invite path with no fragment is not an invite link",
            "read_invite_link",
            {"url": f"https://{PRODUCTION_HOST}/i", "link_host": PRODUCTION_HOST},
            "not_an_invite_link",
        ),
        case(
            "read-group-link",
            "A group link is reserved and its fragment never read",
            "read_invite_link",
            {"url": link_with(FRAGMENT, path="/g"), "link_host": PRODUCTION_HOST},
            "groups_not_yet",
        ),
        case(
            "read-group-link-empty",
            "A group link with nothing after the hash is reserved too",
            "read_invite_link",
            {"url": link_with("", path="/g"), "link_host": PRODUCTION_HOST},
            "groups_not_yet",
        ),
        case(
            "read-version-2",
            "A link of version 2 is a later app's",
            "read_invite_link",
            {"url": link_with(parts_with(0, "2")), "link_host": PRODUCTION_HOST},
            "unknown_invite_version",
        ),
        case(
            "read-version-0",
            "Version 0 is no version",
            "read_invite_link",
            {"url": link_with(parts_with(0, "0")), "link_host": PRODUCTION_HOST},
            "malformed_invite",
        ),
        case(
            "read-version-leading-zero",
            "A version with a leading zero is refused",
            "read_invite_link",
            {"url": link_with(parts_with(0, "01")), "link_host": PRODUCTION_HOST},
            "malformed_invite",
        ),
        case("read-empty-fragment", "Nothing after the hash", "read_invite_link", {"url": link_with(""), "link_host": PRODUCTION_HOST}, "malformed_invite"),
        case(
            "read-three-parts",
            "A fragment without the inviter",
            "read_invite_link",
            {"url": link_with(FRAGMENT.rsplit(".", 1)[0]), "link_host": PRODUCTION_HOST},
            "malformed_invite",
        ),
        case(
            "read-five-parts",
            "A fragment with a fifth part",
            "read_invite_link",
            {"url": link_with(FRAGMENT + ".x"), "link_host": PRODUCTION_HOST},
            "malformed_invite",
        ),
        case(
            "read-padding",
            "Padding after an id is refused",
            "read_invite_link",
            {"url": link_with(parts_with(1, id_text + "==")), "link_host": PRODUCTION_HOST},
            "malformed_invite",
        ),
        case(
            "read-standard-alphabet",
            "Base64's + and / are not base64url",
            "read_invite_link",
            {"url": link_with(parts_with(2, "+/" + b64u(SECRET)[2:])), "link_host": PRODUCTION_HOST},
            "malformed_invite",
        ),
        case(
            "read-non-canonical-id",
            "An id whose last character carries bits past its 16 bytes is refused",
            "read_invite_link",
            {"url": link_with(parts_with(1, loose_id)), "link_host": PRODUCTION_HOST},
            "malformed_invite",
        ),
        case(
            "read-short-inviter",
            "An inviter of 31 bytes is refused",
            "read_invite_link",
            {"url": link_with(parts_with(3, b64u(INVITER[:31]))), "link_host": PRODUCTION_HOST},
            "malformed_invite",
        ),
        case(
            "read-edited-inviter",
            "A link whose inviter was edited still reads: the keys it derives are what fail",
            "read_invite_link",
            {"url": link_with(parts_with(3, b64u(EDITED_INVITER))), "link_host": PRODUCTION_HOST},
        ),
        case("keys-person", "The lookup key, its hash and the MAC key of an invite", "invite_keys", keys),
        case(
            "keys-edited-inviter",
            "The same secret and id with an edited inviter derive other keys and another lookup",
            "invite_keys",
            {**keys, "inviter": EDITED_INVITER},
        ),
        case("keys-other-id", "The same secret and inviter with another id derive other keys", "invite_keys", {**keys, "invite": OTHER_INVITE}),
        case("keys-short-secret", "A secret of 31 bytes is refused", "invite_keys", {**keys, "secret": SECRET[:31]}, "malformed_invite"),
        case("keys-short-id", "An invite id of 15 bytes is refused", "invite_keys", {**keys, "invite": INVITE[:15]}, "malformed_invite"),
        case("join-proof", "The redeemer's join proof: the MAC over the inviter, the id and the redeemer", "join_proof", join),
        case("join-proof-other-redeemer", "Another redeemer's proof for the same invite differs", "join_proof", {**join, "redeemer": OTHER_REDEEMER}),
        case(
            "join-proof-short-redeemer",
            "A redeemer of 31 bytes is refused",
            "join_proof",
            {**join, "redeemer": REDEEMER[:31]},
            "malformed_invite",
        ),
        case("check-join-proof", "The inviter checks the redeemer's proof", "check_join_proof", {**join, "mac": proof}),
        case(
            "check-edited-inviter",
            "A proof made from a link whose inviter was edited fails at the real inviter",
            "check_join_proof",
            {**join, "mac": edited_proof},
            "bad_join_proof",
        ),
        case(
            "check-other-redeemer",
            "A proof checked against another account than the one it names fails",
            "check_join_proof",
            {**join, "redeemer": OTHER_REDEEMER, "mac": proof},
            "bad_join_proof",
        ),
        case(
            "check-other-id",
            "A proof checked against another invite fails",
            "check_join_proof",
            {**join, "invite": OTHER_INVITE, "mac": proof},
            "bad_join_proof",
        ),
        case("check-first-byte", "A proof with its first byte changed fails", "check_join_proof", {**join, "mac": flip(proof, 0)}, "bad_join_proof"),
        case("check-last-byte", "A proof with its last byte changed fails", "check_join_proof", {**join, "mac": flip(proof, 31)}, "bad_join_proof"),
        case("check-short-mac", "A proof of 31 bytes fails", "check_join_proof", {**join, "mac": proof[:31]}, "bad_join_proof"),
        case(
            "check-short-secret",
            "A secret of 31 bytes is refused before any MAC is computed",
            "check_join_proof",
            {**join, "secret": SECRET[:31], "mac": proof},
            "malformed_invite",
        ),
    ]
    return {"$schema": "../vectors.schema.json", "spec": SPEC, "version": VERSION, "cases": cases}


def render(document: dict[str, Value]) -> str:
    """One line per member of each case, as the other vector files have it; Biome then wraps what runs past 160 columns."""
    lines = ["{", f'  "$schema": {json.dumps(document["$schema"])},', f'  "spec": {json.dumps(SPEC)},', f'  "version": {json.dumps(VERSION)},']
    lines.append('  "cases": [')
    for index, item in enumerate(document["cases"]):
        members_text = ",\n".join(f"      {json.dumps(key)}: {json.dumps(value, ensure_ascii=True)}" for key, value in item.items())
        lines.append("    {\n" + members_text + "\n    }" + ("," if index + 1 < len(document["cases"]) else ""))
    lines += ["  ]", "}", ""]
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="compare with the committed file instead of writing it")
    args = parser.parse_args()
    document = build()
    if args.check:
        committed = json.loads(VECTOR_FILE.read_text(encoding="utf-8"))
        if committed != document:
            print(f"{VECTOR_FILE.name} differs from what {Path(__file__).name} writes; run it, then pnpm format", file=sys.stderr)
            return 1
        print(f"{VECTOR_FILE.name}: {len(document['cases'])} cases, as written")
        return 0
    VECTOR_FILE.parent.mkdir(parents=True, exist_ok=True)
    VECTOR_FILE.write_text(render(document), encoding="utf-8", newline="\n")
    print(f"wrote {len(document['cases'])} cases to {VECTOR_FILE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
