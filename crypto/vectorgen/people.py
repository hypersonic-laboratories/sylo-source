#!/usr/bin/env python3
"""Writes the people spec's test vectors (docs/specs/people/v1.md) from the spec's text, apart from the code that runs them.

    python crypto/vectorgen/people.py           write docs/specs/people/v1.vectors.json, then run `pnpm format`
    python crypto/vectorgen/people.py --check   exit 1 if the committed file's cases differ from what this writes

Expected outputs are never written by hand: each case states its inputs and, for a refusal, the code it means to reach, and this file's own
implementation of the spec computes the outputs and confirms the code. It uses only Python's standard library: HKDF is its own, checked against
RFC 5869's test case 3 (no salt), and ChaCha20-Poly1305 is its own, checked against RFC 8439's AEAD test vector (section 2.8.2), before anything
is written. CI runs `--check`, packages/vectors/src/people.test.ts checks every case of the invite and card operations again with Node's own
HKDF, HMAC, SHA-256 and ChaCha20-Poly1305, and apps/edge/src/peer-store.test.ts runs every `peer_store` case against the code a person's Sylo
runs, with the crypto core reading each envelope's header.
"""

from __future__ import annotations

import argparse
import base64
import calendar
import hashlib
import hmac
import json
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any

SPEC = "people"
VERSION = "1.8"
ROOT = Path(__file__).resolve().parents[2]
VECTOR_FILE = ROOT / "docs" / "specs" / SPEC / "v1.vectors.json"

Value = Any

PRODUCTION_HOST = "link.sylo.im"
STAGING_HOST = "link.staging.sylo.im"
ID_BYTES = 16
SECRET_BYTES = 32
ACCOUNT_BYTES = 32
MAC_BYTES = 32
FIRST_BYTES = 32
KEY_BYTES = 32
N_BYTES = 32
BOX_LIMIT = 1024
MAX_REV = 2**32 - 1
MAX_INT = 2**53 - 1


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
    if argument < 4294967296:
        return bytes([major << 5 | 26]) + argument.to_bytes(4, "big")
    return bytes([major << 5 | 27]) + argument.to_bytes(8, "big")


def cbor(value: Value) -> bytes:
    if isinstance(value, bool):
        return b"\xf5" if value else b"\xf4"
    if isinstance(value, int):
        return head(0, value)
    if isinstance(value, bytes):
        return head(2, len(value)) + value
    if isinstance(value, str):
        encoded = value.encode("utf-8")
        return head(3, len(encoded)) + encoded
    if isinstance(value, list):
        return head(4, len(value)) + b"".join(cbor(item) for item in value)
    if isinstance(value, dict):
        # A map's keys in the order of their encodings, shorter first (the crypto objects spec's rule 7).
        pairs = sorted((cbor(key), cbor(item)) for key, item in value.items())
        pairs.sort(key=lambda pair: (len(pair[0]), pair[0]))
        return head(5, len(pairs)) + b"".join(key + item for key, item in pairs)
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


# The people spec: rules 21 to 29 and 54 to 56, as of 1.6.


def write_invite_link(host: str, invite: bytes, secret: bytes, inviter: bytes, first: bytes) -> str:
    require(len(invite) == ID_BYTES, "malformed_invite", "an invite id is 16 bytes")
    require(len(secret) == SECRET_BYTES, "malformed_invite", "a secret is 32 bytes")
    require(len(inviter) == ACCOUNT_BYTES, "malformed_invite", "an account id is 32 bytes")
    require(len(first) == FIRST_BYTES, "malformed_invite", "a first id is 32 bytes")
    return f"https://{host}/i#2.{b64u(invite)}.{b64u(secret)}.{b64u(inviter)}.{b64u(first)}"


VERSION_TEXT = re.compile(r"^[1-9][0-9]{0,8}$")


def read_invite_link(url: str, link_host: str) -> dict[str, Value]:
    person = f"https://{link_host}/i#"
    group = f"https://{link_host}/g#"
    if url.startswith(group):
        raise Refused("groups_not_yet", "a group link is reserved")
    require(url.startswith(person), "not_an_invite_link", "not this build's invite link form")
    parts = url[len(person) :].split(".")
    if parts[0] == "1":
        raise Refused("invite_too_old", "a link of form 1, which no build of 1.6 takes")
    if VERSION_TEXT.fullmatch(parts[0]) is not None and parts[0] != "2":
        raise Refused("unknown_invite_version", "a later version's link")
    require(parts[0] == "2", "malformed_invite", "no version 2")
    require(len(parts) == 5, "malformed_invite", "not five parts")
    return {
        "kind": "person",
        "invite": from_b64u(parts[1], ID_BYTES),
        "secret": from_b64u(parts[2], SECRET_BYTES),
        "inviter": from_b64u(parts[3], ACCOUNT_BYTES),
        "first": from_b64u(parts[4], FIRST_BYTES),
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


def accept_proof(secret: bytes, inviter: bytes, invite: bytes, redeemer: bytes, first: bytes) -> bytes:
    """Rule 28 from 1.6: the proof binds the redeemer's own first id under the tag `sylo/v1/invite-accept`."""
    sizes(secret, inviter, invite)
    require(len(redeemer) == ACCOUNT_BYTES, "malformed_invite", "an account id is 32 bytes")
    require(len(first) == FIRST_BYTES, "malformed_invite", "a first id is 32 bytes")
    mac_key = invite_keys(secret, inviter, invite)["mac_key"]
    return hmac.new(mac_key, tagged("sylo/v1/invite-accept", inviter, invite, redeemer, first), hashlib.sha256).digest()


def check_accept_proof(secret: bytes, inviter: bytes, invite: bytes, redeemer: bytes, first: bytes, mac: bytes) -> dict[str, Value]:
    expected = accept_proof(secret, inviter, invite, redeemer, first)
    require(len(mac) == MAC_BYTES, "bad_join_proof", "a join proof's MAC is 32 bytes")
    require(hmac.compare_digest(expected, mac), "bad_join_proof", "the MAC does not verify")
    return {"valid": True}


def contact_key(secret: bytes, inviter: bytes, invite: bytes) -> bytes:
    """Rule 54: the key every card between the two accounts linked through the invite is sealed under."""
    sizes(secret, inviter, invite)
    return hkdf(secret, tagged("sylo/v1/contact-key", inviter, invite))


# ChaCha20-Poly1305 (RFC 8439), for the card's box (rule 56).


def chacha20_block(key: bytes, counter: int, nonce: bytes) -> bytes:
    def rotl(value: int, by: int) -> int:
        return ((value << by) & 0xFFFFFFFF) | (value >> (32 - by))

    def quarter(state: list[int], a: int, b: int, c: int, d: int) -> None:
        state[a] = (state[a] + state[b]) & 0xFFFFFFFF
        state[d] = rotl(state[d] ^ state[a], 16)
        state[c] = (state[c] + state[d]) & 0xFFFFFFFF
        state[b] = rotl(state[b] ^ state[c], 12)
        state[a] = (state[a] + state[b]) & 0xFFFFFFFF
        state[d] = rotl(state[d] ^ state[a], 8)
        state[c] = (state[c] + state[d]) & 0xFFFFFFFF
        state[b] = rotl(state[b] ^ state[c], 7)

    words = [0x61707865, 0x3320646E, 0x79622D32, 0x6B206574]
    words += [int.from_bytes(key[i : i + 4], "little") for i in range(0, 32, 4)]
    words += [counter] + [int.from_bytes(nonce[i : i + 4], "little") for i in range(0, 12, 4)]
    state = list(words)
    for _ in range(10):
        quarter(state, 0, 4, 8, 12)
        quarter(state, 1, 5, 9, 13)
        quarter(state, 2, 6, 10, 14)
        quarter(state, 3, 7, 11, 15)
        quarter(state, 0, 5, 10, 15)
        quarter(state, 1, 6, 11, 12)
        quarter(state, 2, 7, 8, 13)
        quarter(state, 3, 4, 9, 14)
    return b"".join(((state[i] + words[i]) & 0xFFFFFFFF).to_bytes(4, "little") for i in range(16))


def chacha20(key: bytes, counter: int, nonce: bytes, data: bytes) -> bytes:
    out = bytearray()
    for block in range(0, len(data), 64):
        stream = chacha20_block(key, counter + block // 64, nonce)
        out += bytes(a ^ b for a, b in zip(data[block : block + 64], stream))
    return bytes(out)


def poly1305(key: bytes, message: bytes) -> bytes:
    r = int.from_bytes(key[:16], "little") & 0x0FFFFFFC0FFFFFFC0FFFFFFC0FFFFFFF
    s = int.from_bytes(key[16:32], "little")
    p = (1 << 130) - 5
    accumulator = 0
    for at in range(0, len(message), 16):
        accumulator = (accumulator + int.from_bytes(message[at : at + 16] + b"\x01", "little")) * r % p
    return ((accumulator + s) % (1 << 128)).to_bytes(16, "little")


def aead_mac_data(ad: bytes, ciphertext: bytes) -> bytes:
    def pad(data: bytes) -> bytes:
        return bytes(-len(data) % 16)

    return ad + pad(ad) + ciphertext + pad(ciphertext) + len(ad).to_bytes(8, "little") + len(ciphertext).to_bytes(8, "little")


def aead_seal(key: bytes, nonce: bytes, plaintext: bytes, ad: bytes) -> bytes:
    ciphertext = chacha20(key, 1, nonce, plaintext)
    return ciphertext + poly1305(chacha20_block(key, 0, nonce)[:32], aead_mac_data(ad, ciphertext))


def aead_open(key: bytes, nonce: bytes, sealed: bytes, ad: bytes) -> bytes | None:
    if len(sealed) < 16:
        return None
    ciphertext, tag = sealed[:-16], sealed[-16:]
    if not hmac.compare_digest(poly1305(chacha20_block(key, 0, nonce)[:32], aead_mac_data(ad, ciphertext)), tag):
        return None
    return chacha20(key, 1, nonce, ciphertext)


def check_aead() -> None:
    """RFC 8439, section 2.8.2: the AEAD's own test vector."""
    key = bytes(range(0x80, 0xA0))
    nonce = bytes.fromhex("070000004041424344454647")
    ad = bytes.fromhex("50515253c0c1c2c3c4c5c6c7")
    plaintext = b"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."
    sealed = aead_seal(key, nonce, plaintext, ad)
    if sealed[:16].hex() != "d31a8d34648e60db7b86afbc53ef7ec2" or sealed[-16:].hex() != "1ae10b594f09e26a7e902ecbd0600691":
        raise SystemExit("ChaCha20-Poly1305 does not match RFC 8439's test vector")
    if aead_open(key, nonce, sealed, ad) != plaintext:
        raise SystemExit("ChaCha20-Poly1305 does not open what it sealed")


# Canonical CBOR read back: the profile's values, refusing what the profile has no room for; canonical exactly when it encodes again to the
# same bytes, since the profile gives each value one encoding.


class NotCbor(Exception):
    pass


def decode_cbor(data: bytes) -> Value:
    def argument(at: int, info: int) -> tuple[int, int]:
        if info < 24:
            return info, at
        size = {24: 1, 25: 2, 26: 4, 27: 8}.get(info)
        if size is None or at + size > len(data):
            raise NotCbor("no such head")
        return int.from_bytes(data[at : at + size], "big"), at + size

    def item(at: int, depth: int) -> tuple[Value, int]:
        if depth > 16 or at >= len(data):
            raise NotCbor("too deep or cut short")
        major, info = data[at] >> 5, data[at] & 0x1F
        if major == 7:
            if data[at] in (0xF4, 0xF5):
                return data[at] == 0xF5, at + 1
            raise NotCbor("no other simple value or float")
        value, at = argument(at + 1, info)
        if major in (0, 1):
            if value > MAX_INT:
                raise NotCbor("an integer past 2^53 - 1")
            return (value if major == 0 else -1 - value), at
        if major in (2, 3):
            if at + value > len(data):
                raise NotCbor("cut short")
            chunk = data[at : at + value]
            if major == 2:
                return chunk, at + value
            try:
                return chunk.decode("utf-8"), at + value
            except UnicodeDecodeError as error:
                raise NotCbor("not UTF-8") from error
        if major == 4:
            items = []
            for _ in range(value):
                one, at = item(at, depth + 1)
                items.append(one)
            return items, at
        if major == 5:
            members: dict[str, Value] = {}
            for _ in range(value):
                key, at = item(at, depth + 1)
                if not isinstance(key, str) or key in members:
                    raise NotCbor("a map's key is text, once")
                members[key], at = item(at, depth + 1)
            return members, at
        raise NotCbor("no tags")

    value, end = item(0, 1)
    if end != len(data) or cbor(value) != data:
        raise NotCbor("not the one encoding of its value")
    return value


# The contact card (rule 55) and its box (rule 56).

CARD_MEMBERS = {"v", "from", "to", "rev", "name", "creature", "at"}
NO_READER = bytes(32)
WHITE_SPACE = {*range(0x09, 0x0E), 0x20, 0x85, 0xA0, 0x1680, *range(0x2000, 0x200B), 0x2028, 0x2029, 0x202F, 0x205F, 0x3000}
REFUSED_IN_NAMES = {
    *range(0x00, 0x20),
    *range(0x7F, 0xA0),
    0x061C,
    0x200E,
    0x200F,
    *range(0x202A, 0x202F),
    *range(0x2066, 0x206A),
    *range(0x200B, 0x200E),
    0x2060,
    0xFEFF,
    0x2028,
    0x2029,
}
CREATURE = re.compile(r"^[a-z][a-z0-9]*(-[a-z0-9]+)*$")
BIRTHDAY = re.compile(r"^(?:([0-9]{4})-)?([0-9]{2})-([0-9]{2})$")


def is_int(value: Value, low: int, high: int) -> bool:
    return type(value) is int and low <= value <= high


def is_card_name(name: Value) -> bool:
    return (
        isinstance(name, str)
        and 1 <= len(name) <= 64
        and not any(ord(c) in REFUSED_IN_NAMES for c in name)
        and ord(name[0]) not in WHITE_SPACE
        and ord(name[-1]) not in WHITE_SPACE
        and unicodedata.is_normalized("NFC", name)
    )


def is_birthday(text: Value) -> bool:
    match = BIRTHDAY.fullmatch(text) if isinstance(text, str) else None
    if match is None:
        return False
    year = int(match.group(1)) if match.group(1) is not None else None
    month, day = int(match.group(2)), int(match.group(3))
    if year == 0 or not 1 <= month <= 12:
        return False
    # MM-DD is read as in a leap year, so 02-29 is one.
    return 1 <= day <= calendar.monthrange(2000 if year is None else year, month)[1]


def check_card(card: Value) -> None:
    shaped = (
        isinstance(card, dict)
        and CARD_MEMBERS <= set(card) <= CARD_MEMBERS | {"birthday"}
        and is_int(card.get("v"), 1, 1)
        and isinstance(card.get("from"), bytes)
        and len(card["from"]) == ACCOUNT_BYTES
        and isinstance(card.get("to"), bytes)
        and len(card["to"]) == ACCOUNT_BYTES
        and is_int(card.get("rev"), 0, MAX_REV)
        # An invite card is the one of rev 0, and only it has no reader.
        and (card["rev"] == 0) == (card["to"] == NO_READER)
        and is_card_name(card.get("name"))
        and isinstance(card.get("creature"), str)
        and len(card["creature"]) <= 32
        and CREATURE.fullmatch(card["creature"]) is not None
        and ("birthday" not in card or is_birthday(card["birthday"]))
        and is_int(card.get("at"), 0, MAX_INT)
    )
    require(shaped, "malformed_card", "not a card of rule 55")


def card_key_and_ad(key: bytes, n: bytes, writer: bytes, reader: bytes, invite: bytes, rev: int) -> tuple[bytes, bytes]:
    return hkdf(key, tagged("sylo/v1/contact-card", n)), tagged("sylo/v1/contact-card-ad", writer, reader, invite, rev)


def box_of(key: bytes, invite: bytes, n: bytes, plaintext: bytes, writer: bytes, reader: bytes, rev: int) -> bytes:
    """A box of `plaintext` sealed for a writer, reader and rev: any bytes, so a case can seal what no writer would."""
    card_key, ad = card_key_and_ad(key, n, writer, reader, invite, rev)
    return cbor({"v": 1, "n": n, "sealed": aead_seal(card_key, bytes(12), plaintext, ad)})


def seal_contact_card(key: bytes, invite: bytes, n: bytes, card: dict[str, Value]) -> bytes:
    require(len(key) == KEY_BYTES and len(invite) == ID_BYTES and len(n) == N_BYTES, "malformed_card", "a key, an id or an n of the wrong size")
    check_card(card)
    sealed = box_of(key, invite, n, cbor(card), card["from"], card["to"], card["rev"])
    require(len(sealed) <= BOX_LIMIT, "malformed_card", "a box over 1024 bytes")
    return sealed


def open_contact_card(key: bytes, sealed_box: bytes, writer: bytes, reader: bytes, invite: bytes, rev: int) -> dict[str, Value]:
    sized = len(key) == KEY_BYTES and len(writer) == ACCOUNT_BYTES and len(reader) == ACCOUNT_BYTES and len(invite) == ID_BYTES
    require(sized and is_int(rev, 0, MAX_REV), "malformed_card", "a key, an account, an id or a rev of the wrong size")
    require(len(sealed_box) <= BOX_LIMIT, "malformed_card", "a box over 1024 bytes")
    try:
        members = decode_cbor(sealed_box)
    except NotCbor as error:
        raise Refused("malformed_card", "a box that isn't canonical CBOR") from error
    shaped = (
        isinstance(members, dict)
        and set(members) == {"v", "n", "sealed"}
        and is_int(members["v"], 1, 1)
        and isinstance(members["n"], bytes)
        and len(members["n"]) == N_BYTES
        and isinstance(members["sealed"], bytes)
    )
    require(shaped, "malformed_card", "not exactly v 1, n of 32 bytes and sealed")
    card_key, ad = card_key_and_ad(key, members["n"], writer, reader, invite, rev)
    plaintext = aead_open(card_key, bytes(12), members["sealed"], ad)
    require(plaintext is not None, "bad_contact_card", "sealed doesn't open")
    try:
        card = decode_cbor(plaintext)
    except NotCbor as error:
        raise Refused("malformed_card", "a card that isn't canonical CBOR") from error
    check_card(card)
    require(card["from"] == writer and card["to"] == reader and card["rev"] == rev, "bad_contact_card", "another from, to or rev")
    return {"card": card}


# The contact photo (rule 61) and its box (rule 62).

JPEG_LIMIT = 16384
PICTURE_LIMIT = 1048576
PHOTO_BOX_LIMIT = 16896
PHOTO_MEMBERS = {"v", "from", "to", "rev", "at"}


def take(data: bytes, at: int, count: int) -> tuple[bytes, int]:
    """`count` bytes of `data` from `at`, all of them there, and where they end."""
    require(at + count <= len(data), "malformed_photo", "cut short")
    return data[at : at + count], at + count


def check_quantization(payload: bytes) -> set[int]:
    require(len(payload) > 0 and len(payload) % 65 == 0, "malformed_photo", "a DQT not of whole 8-bit tables")
    tables = [payload[at : at + 65] for at in range(0, len(payload), 65)]
    require(all(table[0] <= 3 and 0 not in table[1:] for table in tables), "malformed_photo", "a DQT's id, precision or entry")
    return {table[0] for table in tables}


def check_huffman(payload: bytes) -> set[int]:
    given, at = set(), 0
    while True:
        named, at = take(payload, at, 1)
        counts, at = take(payload, at, 16)
        left = 1
        for count in counts:
            left = left * 2 - count
            require(left >= 0, "malformed_photo", "an over-full DHT")
        require(named[0] in {0x00, 0x01, 0x10, 0x11} and 1 <= sum(counts) <= 256, "malformed_photo", "a DHT's class, id or symbols")
        _, at = take(payload, at, sum(counts))
        given.add(named[0])
        if at == len(payload):
            return given


def check_frame(payload: bytes) -> list[tuple[int, int]]:
    """The frame's components, each its id and its quantization table."""
    require(len(payload) in {9, 15} and payload[0] == 8 and len(payload) == 6 + 3 * payload[5], "malformed_photo", "a SOF0's precision, components or length")
    sides = [int.from_bytes(payload[1:3], "big"), int.from_bytes(payload[3:5], "big")]
    require(all(1 <= side <= 512 for side in sides), "malformed_photo", "a side outside 1 to 512")
    parts = [payload[at : at + 3] for at in range(6, len(payload), 3)]
    require(len({part[0] for part in parts}) == len(parts), "malformed_photo", "two components of one id")
    require(all(1 <= part[1] >> 4 <= 4 and 1 <= part[1] & 15 <= 4 and part[2] <= 3 for part in parts), "malformed_photo", "a component's factors or table")
    units = sum((part[1] >> 4) * (part[1] & 15) for part in parts)
    require(len(parts) == 1 or units <= 10, "malformed_photo", "more than 10 blocks to a unit")
    return [(part[0], part[2]) for part in parts]


def clean_photo(picture: bytes) -> bytes:
    """Rule 61: the picture's tables, frame and one scan alone."""
    require(len(picture) <= PICTURE_LIMIT, "malformed_photo", "over 1048576 bytes")
    require(picture[:2] == b"\xff\xd8", "malformed_photo", "no SOI at offset 0")
    out, at, frame, quantization, huffman, interval = picture[:2], 2, None, set(), set(), 0

    def marker(at: int) -> tuple[int, int]:
        lead, at = take(picture, at, 1)
        require(lead == b"\xff", "malformed_photo", "no marker where one stands")
        code = lead
        while code == b"\xff":
            code, at = take(picture, at, 1)
        return code[0], at

    while True:
        code, at = marker(at)
        require(code in {0xC0, 0xC4, 0xDA, 0xDB, 0xDD, 0xFE, *range(0xE0, 0xF0)}, "malformed_photo", f"a marker FF {code:02X}")
        size, at = take(picture, at, 2)
        length = int.from_bytes(size, "big")
        require(length >= 2, "malformed_photo", "a length that doesn't count itself")
        payload, at = take(picture, at, length - 2)
        if code == 0xFE or code >= 0xE0:
            continue
        if code == 0xDB:
            quantization |= check_quantization(payload)
        elif code == 0xC4:
            huffman |= check_huffman(payload)
        elif code == 0xDD:
            require(len(payload) == 2, "malformed_photo", "a DRI not of one interval")
            interval = int.from_bytes(payload, "big")
        elif code == 0xC0:
            require(frame is None, "malformed_photo", "two frames")
            frame = check_frame(payload)
        out += bytes([0xFF, code]) + size + payload
        if code == 0xDA:
            break
    require(frame is not None and len(payload) == 4 + 2 * len(frame) and payload[0] == len(frame), "malformed_photo", "an SOS not of the whole frame")
    require(payload[-3:] == b"\x00\x3f\x00", "malformed_photo", "an SOS not over the baseline range")
    for index, (component, table) in enumerate(frame):
        named = payload[2 + 2 * index]
        require(payload[1 + 2 * index] == component, "malformed_photo", "an SOS out of the frame's order")
        require(named >> 4 <= 1 and named & 15 <= 1 and table in quantization, "malformed_photo", "a table id, or a table never given")
        require({named >> 4, 0x10 | named & 15} <= huffman, "malformed_photo", "a Huffman table never given")
    start, turn = at, 0
    while True:
        at = picture.find(b"\xff", at)
        require(0 <= at < len(picture) - 1, "malformed_photo", "a scan with no end")
        following = picture[at + 1]
        if following != 0 and not (interval and following == 0xD0 + turn % 8):
            break
        turn += following != 0
        at += 2
    require(at > start, "malformed_photo", "a scan with no data")
    code, _ = marker(at)
    require(code == 0xD9, "malformed_photo", "something but EOI after the scan")
    return out + picture[start:at] + b"\xff\xd9"


def check_photo(photo: Value) -> None:
    shaped = (
        isinstance(photo, dict)
        and PHOTO_MEMBERS <= set(photo) <= PHOTO_MEMBERS | {"jpeg"}
        and is_int(photo.get("v"), 1, 1)
        and isinstance(photo.get("from"), bytes)
        and len(photo["from"]) == ACCOUNT_BYTES
        and isinstance(photo.get("to"), bytes)
        and len(photo["to"]) == ACCOUNT_BYTES
        and photo["to"] != NO_READER
        and is_int(photo.get("rev"), 1, MAX_REV)
        and is_int(photo.get("at"), 0, MAX_INT)
    )
    require(shaped, "malformed_photo", "not a photo of rule 61")
    if "jpeg" in photo:
        jpeg = photo["jpeg"]
        require(isinstance(jpeg, bytes) and len(jpeg) <= JPEG_LIMIT and clean_photo(jpeg) == jpeg, "malformed_photo", "a jpeg that isn't clean, or over 16384 bytes")


def photo_box_of(key: bytes, invite: bytes, n: bytes, plaintext: bytes, writer: bytes, reader: bytes, rev: int) -> bytes:
    photo_key, ad = hkdf(key, tagged("sylo/v1/contact-photo", n)), tagged("sylo/v1/contact-photo-ad", writer, reader, invite, rev)
    return cbor({"v": 1, "n": n, "sealed": aead_seal(photo_key, bytes(12), plaintext, ad)})


def seal_contact_photo(key: bytes, invite: bytes, n: bytes, photo: dict[str, Value]) -> bytes:
    require(len(key) == KEY_BYTES and len(invite) == ID_BYTES and len(n) == N_BYTES, "malformed_photo", "a key, an id or an n of the wrong size")
    check_photo(photo)
    sealed = photo_box_of(key, invite, n, cbor(photo), photo["from"], photo["to"], photo["rev"])
    require(len(sealed) <= PHOTO_BOX_LIMIT, "malformed_photo", "a box over 16896 bytes")
    return sealed


def open_contact_photo(key: bytes, sealed_box: bytes, writer: bytes, reader: bytes, invite: bytes, rev: int) -> dict[str, Value]:
    sized = len(key) == KEY_BYTES and len(writer) == ACCOUNT_BYTES and len(reader) == ACCOUNT_BYTES and len(invite) == ID_BYTES
    require(sized and is_int(rev, 1, MAX_REV), "malformed_photo", "a key, an account, an id or a rev of the wrong size")
    require(len(sealed_box) <= PHOTO_BOX_LIMIT, "malformed_photo", "a box over 16896 bytes")
    try:
        members = decode_cbor(sealed_box)
    except NotCbor as error:
        raise Refused("malformed_photo", "a box that isn't canonical CBOR") from error
    shaped = (
        isinstance(members, dict)
        and set(members) == {"v", "n", "sealed"}
        and is_int(members["v"], 1, 1)
        and isinstance(members["n"], bytes)
        and len(members["n"]) == N_BYTES
        and isinstance(members["sealed"], bytes)
    )
    require(shaped, "malformed_photo", "not exactly v 1, n of 32 bytes and sealed")
    photo_key = hkdf(key, tagged("sylo/v1/contact-photo", members["n"]))
    plaintext = aead_open(photo_key, bytes(12), members["sealed"], tagged("sylo/v1/contact-photo-ad", writer, reader, invite, rev))
    require(plaintext is not None, "bad_contact_photo", "sealed doesn't open")
    try:
        photo = decode_cbor(plaintext)
    except NotCbor as error:
        raise Refused("malformed_photo", "a photo that isn't canonical CBOR") from error
    check_photo(photo)
    require(photo["from"] == writer and photo["to"] == reader and photo["rev"] == rev, "bad_contact_photo", "another from, to or rev")
    return {"photo": photo}


# The items with words (rule 64): the body of a request, a question, an answer and a withdrawal.

BODY_LIMIT = 60000
ITEM_MEMBERS = {
    "request": ({"text"},),
    "ask": ({"text"},),
    "answer": ({"re", "did"}, {"re", "text"}),
    "withdraw": ({"re"},),
}
REFUSED_IN_ITEMS = ({*range(0x00, 0x20), *range(0x7F, 0xA0), *range(0x202A, 0x202F), *range(0x2066, 0x206A), 0x2028, 0x2029}) - {0x0A}


def is_item_text(text: Value) -> bool:
    return (
        isinstance(text, str)
        and not any(ord(point) in REFUSED_IN_ITEMS for point in text)
        and any(ord(point) not in WHITE_SPACE and unicodedata.category(point) != "Cf" for point in text)
        and unicodedata.normalize("NFC", text) == text
    )


def check_item_members(kind: str, members: Value) -> None:
    code = "malformed_item_body"
    require(isinstance(members, dict) and set(members) in ITEM_MEMBERS[kind], code, f"exactly the members of {kind}")
    if "text" in members:
        require(is_item_text(members["text"]), code, "text of rule 64")
    if "re" in members:
        require(isinstance(members["re"], bytes) and len(members["re"]) == ID_BYTES, code, "re is an item's id")
    if "did" in members:
        require(members["did"] in ("on_it", "seen"), code, "did is on_it or seen")


def write_item_body(kind: str, members: dict[str, Value]) -> bytes:
    require(kind in ITEM_MEMBERS, "unknown_item_kind", "one of the four kinds")
    body = cbor(members)
    require(len(body) <= BODY_LIMIT, "too_large", "a body of at most 60000 bytes")
    check_item_members(kind, members)
    return body


def read_item_body(kind: str, body: bytes) -> dict[str, Value]:
    require(kind in ITEM_MEMBERS, "unknown_item_kind", "one of the four kinds")
    require(len(body) <= BODY_LIMIT, "malformed_item_body", "a body of at most 60000 bytes")
    try:
        members = decode_cbor(body)
    except NotCbor as error:
        raise Refused("malformed_item_body", str(error)) from error
    check_item_members(kind, members)
    return members


def safety_code(account: bytes, identity: bytes) -> dict[str, Value]:
    """Rule 33: H(T("sylo/v1/safety-code", account, identity)), and six groups of five digits."""
    require(len(account) == ACCOUNT_BYTES and len(identity) == 32, "malformed_input", "an account id and an identity key are 32 bytes")
    code = sha256(tagged("sylo/v1/safety-code", account, identity))
    text = " ".join(f"{int.from_bytes(code[5 * i : 5 * i + 5], 'big') % 100000:05d}" for i in range(6))
    return {"code": code, "text": text}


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
FIRST = fixed("inviter first id", FIRST_BYTES)
REDEEMER_FIRST = fixed("redeemer first id", FIRST_BYTES)
SECOND_SECRET = fixed("second invite secret", SECRET_BYTES)


def edited(account: bytes) -> bytes:
    """An inviter's account id with one character of its text changed: the first, moved one place along the alphabet."""
    text = b64u(account)
    alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    changed = alphabet[(alphabet.index(text[0]) + 1) % 64] + text[1:]
    return from_b64u(changed, ACCOUNT_BYTES)


EDITED_INVITER = edited(INVITER)
LINK = write_invite_link(PRODUCTION_HOST, INVITE, SECRET, INVITER, FIRST)
FRAGMENT = LINK.split("#", 1)[1]


def hexed(value: Value) -> Value:
    if isinstance(value, bytes):
        return {"hex": value.hex()}
    if isinstance(value, dict):
        return {key: hexed(item) for key, item in value.items()}
    if isinstance(value, list):
        return [hexed(item) for item in value]
    return value


def flip(data: bytes, index: int) -> bytes:
    changed = bytearray(data)
    changed[index] ^= 0x01
    return bytes(changed)


# The route between two Sylos (rules 39 to 41, version 1.1): `peer_store`, one step with no key.

MAX_ENVELOPE = 65536
HOUR_CALLS = 120
HOUR_MS = 3_600_000
DAY_MS = 86_400_000
SENDER_DAY = 30
SENDER_HELD = 270
SENDER_HELD_BYTES = 6_553_600
ALL_DAY = 300
ALL_HELD = 2700
ALL_HELD_BYTES = 65_536_000
MAX_LIFE = 604_800_000
AT_AHEAD = 300_000
SLACK = 120_000
MAX_SENDERS = 8192


def current_at(peers: dict[str, Value], at: int) -> Value:
    """The crypto objects spec's rules 24 and 339: the latest `from` not after `at` among the epochs not older than the rotation epoch."""
    live = [entry for entry in peers["epochs"] if entry["epoch"] >= peers["rotation"]]
    begun = [entry for entry in live if entry["from"] <= at]
    if begun:
        return max(begun, key=lambda entry: (entry["from"], entry["epoch"]))
    return next((entry for entry in live if peers["rotation"] != 0 and entry["epoch"] == peers["rotation"]), None)


def takeable(peers: dict[str, Value], now: int) -> list[bytes]:
    """Rule 39, step 7: current at some moment within 120000 ms of the clock, before or after."""
    start, end = now - SLACK, now + SLACK
    moments = [start] + [entry["from"] for entry in peers["epochs"] if start < entry["from"] <= end]
    found = [current_at(peers, moment) for moment in moments]
    return [entry["kid"] for entry in found if entry is not None]


def sender_of(state: dict[str, Value], sender: bytes, now: int) -> dict[str, Value]:
    """What the store keeps of one sender (rules 40 and 41): the same members whether or not the sender is blocked or admitted."""
    row = next((each for each in state["senders"] if each["account"] == sender), None)
    if row is None:
        return {"known": False, "calls": [], "items": 0, "charged": 0, "held": 0, "held_charged": 0, "held_bytes": 0, "held_bytes_charged": 0}
    today = row["day"] == now // DAY_MS
    return {
        "known": True,
        "calls": [at for at in row["calls"] if at > now - HOUR_MS],
        "items": row["items"] if today else 0,
        "charged": row["charged"] if today else 0,
        "held": row["held"],
        "held_charged": row["held_charged"],
        "held_bytes": row["held_bytes"],
        "held_bytes_charged": row["held_bytes_charged"],
    }


def sender_decision(state: dict[str, Value], sender: bytes, envelope: bytes, header: Value, now: int) -> dict[str, Value]:
    """Rules 39 to 41 for one sender. It reads neither `blocked` nor `admitted`: rule 40 is that it has no need to."""

    def answered(answer: str, code: str | None = None, card: bytes | None = None, taken: bool = False) -> dict[str, Value]:
        out: dict[str, Value] = {"answer": answer}
        if code is not None:
            out["code"] = code
        if card is not None:
            out["card"] = card
        out["taken"] = taken
        return out

    if state["production"]:
        return answered("refused", "not_available")
    if state["chain"] != "held":
        return answered("gone" if state["chain"] == "deleted" else "busy")
    counts = sender_of(state, sender, now)
    totals = state["totals"]
    # What everyone else charged to the receiver: the shared totals less this sender's own part of them.
    others_items = max(0, (totals["items"] if totals["day"] == now // DAY_MS else 0) - counts["charged"])
    others_held = totals["held"] - counts["held_charged"]
    others_bytes = totals["held_bytes"] - counts["held_bytes_charged"]
    if not counts["known"] and max(len(state["senders"]), state["sender_rows"]) >= MAX_SENDERS:
        return answered("busy")
    if len(counts["calls"]) >= HOUR_CALLS:
        return answered("busy")
    if len(envelope) > MAX_ENVELOPE:
        return answered("refused", "too_large")
    if header is None or header.get("auth") is True:
        return answered("refused", "bad_envelope")
    ctx = header["ctx"]
    good = (
        sorted(ctx) == ["at", "exp", "from", "id", "to", "use"]
        and ctx["use"] == "peer-item"
        and ctx["from"] == sender
        and ctx["to"] == state["account"]
        and isinstance(ctx["id"], bytes)
        and len(ctx["id"]) == 16
        and ctx["exp"] > ctx["at"]
        and ctx["exp"] - ctx["at"] <= MAX_LIFE
        and ctx["at"] <= now + AT_AHEAD
        and ctx["exp"] > now
    )
    if not good:
        return answered("refused", "bad_envelope")
    if header["kid"] not in takeable(state["peers"], now):
        return answered("stale_key", card=state.get("card"))
    listed = [each for each in state["seen"] if each["from"] == sender and each["id"] == ctx["id"] and each["exp"] > now]
    if listed:
        return answered("held")
    if (
        counts["items"] >= SENDER_DAY
        or counts["held"] >= SENDER_HELD
        or others_items + counts["items"] >= ALL_DAY
        or others_held + counts["held"] >= ALL_HELD
        or counts["held_bytes"] + len(envelope) > SENDER_HELD_BYTES
        or others_bytes + counts["held_bytes"] + len(envelope) > ALL_HELD_BYTES
    ):
        return answered("busy")
    return answered("held", taken=True)


def peer_store(state: dict[str, Value], sender: bytes, envelope: bytes, header: Value, now: int) -> dict[str, Value]:
    """Rules 39 to 41. `header` is the envelope's header as this file made it, or None for bytes that are no envelope's.

    The sender's decision first, then the one flag: an id taken from a sender that is blocked or not admitted has no envelope stored (rule 40)."""
    decided = sender_decision(state, sender, envelope, header, now)
    hidden = sender in state["blocked"] or sender not in state["admitted"]
    taken = decided.pop("taken")
    return {**decided, "stored": taken and not hidden}


def uncharged(state: dict[str, Value], sender: bytes) -> dict[str, Value]:
    """The state with nothing of `sender`'s charged to the receiver: what a block leaves (rule 40). The sender's own counts are untouched."""
    row = next((each for each in state["senders"] if each["account"] == sender), None)
    if row is None:
        return state
    totals = state["totals"]
    today = row["day"] == totals["day"]
    return {
        **state,
        "totals": {
            "day": totals["day"],
            "items": totals["items"] - (row["charged"] if today else 0),
            "held": totals["held"] - row["held_charged"],
            "held_bytes": totals["held_bytes"] - row["held_bytes_charged"],
            "stored": totals["stored"] - row["stored"],
        },
        "senders": [
            {**each, "charged": 0, "held_charged": 0, "held_bytes_charged": 0, "stored": 0} if each is row else each for each in state["senders"]
        ],
    }


ME = fixed("receiver account", ACCOUNT_BYTES)
ANA = fixed("sender account", ACCOUNT_BYTES)
BEA = fixed("another sender account", ACCOUNT_BYTES)
ITEM = fixed("item id", ID_BYTES)
NOW = 1_800_000_000_000
KID_1 = fixed("peers epoch 1 key id", 32)
KID_2 = fixed("peers epoch 2 key id", 32)
KID_3 = fixed("peers epoch 3 key id", 32)
OWN_CARD = fixed("the account's own card, as the store hands it back unread", 180)
LONG_AGO = NOW - 30 * DAY_MS


def envelope_of(
    kid: bytes = KID_1,
    ctx: dict[str, Value] | None = None,
    auth: bool = False,
    header_type: str = "envelope",
    size: int | None = None,
    **changed: Value,
) -> tuple[bytes, Value]:
    """An envelope as a carrier sees one (the crypto objects spec's rules 33 and 34): its header, and a payload nothing here reads."""
    context = {"use": "peer-item", "from": ANA, "to": ME, "id": ITEM, "at": NOW - 1000, "exp": NOW + DAY_MS} if ctx is None else dict(ctx)
    context.update(changed)
    header: dict[str, Value] = {
        "v": 1,
        "type": header_type,
        "kem": 32,
        "kid": kid,
        "enc": fixed("encapsulated key", 32),
        "wrap": fixed("wrapped file key", 80),
        "ctx": context,
    }
    if auth:
        header["auth"] = True
    encoded = cbor(header)
    payload = fixed("sealed payload", 216 if size is None else size - len(encoded))
    return encoded + payload, (header if header_type == "envelope" else None)


def totals_of(items: int = 0, held: int = 0, stored: int | None = None, day: int = NOW // DAY_MS, held_bytes: int = 0) -> dict[str, Value]:
    """The receiver's shared totals: the day's items, the items held with their bytes, and the envelopes stored, which are the held ones unless said."""
    return {"day": day, "items": items, "held": held, "held_bytes": held_bytes, "stored": held if stored is None else stored}


def state_of(**changed: Value) -> dict[str, Value]:
    state: dict[str, Value] = {
        "production": False,
        "account": ME,
        "chain": "held",
        "peers": {"rotation": 0, "epochs": [{"epoch": 1, "kid": KID_1, "from": LONG_AGO}]},
        "blocked": [],
        "admitted": [ANA, BEA],
        "totals": totals_of(),
        "senders": [],
        "sender_rows": 0,
        "seen": [],
    }
    state.update(changed)
    return state


def counts_of(account: bytes = ANA, **changed: Value) -> dict[str, Value]:
    """A sender's row with nothing of it charged to the receiver: `items`, `held` and `kept` are the sender's own, whatever was stored."""
    row: dict[str, Value] = {
        "account": account,
        "calls": [],
        "day": NOW // DAY_MS,
        "items": 0,
        "charged": 0,
        "held": 0,
        "held_charged": 0,
        "held_bytes": 0,
        "held_bytes_charged": 0,
        "kept": 0,
        "stored": 0,
    }
    row.update(changed)
    return row


def stored_of(account: bytes = ANA, items: int = 0, held: int = 0, **changed: Value) -> dict[str, Value]:
    """A sender's row with every item of it stored and charged, as an admitted sender's that was never blocked."""
    return counts_of(account, items=items, charged=items, held=held, held_charged=held, kept=held, stored=held, **changed)


def store_cases() -> list[dict[str, Value]]:
    made: list[dict[str, Value]] = []

    def add(
        case_id: str,
        description: str,
        state: dict[str, Value],
        sealed: tuple[bytes, Value],
        want: str,
        sender: bytes = ANA,
        now: int = NOW,
        hide: bool = True,
    ) -> None:
        envelope, header = sealed
        variants = [("", "", state)]
        if hide:
            # Rule 40: a blocked sender, and one that isn't admitted, get the same answer, and nothing of theirs is stored.
            bare = uncharged(state, sender)
            variants.append(("-blocked", ", from a blocked sender", {**bare, "blocked": [*state["blocked"], sender]}))
            variants.append(
                ("-unadmitted", ", from a sender that isn't admitted", {**bare, "admitted": [each for each in state["admitted"] if each != sender]}),
            )
        plain = peer_store(state, sender, envelope, header, now)
        if "/".join(filter(None, [plain["answer"], plain.get("code")])) != want:
            raise SystemExit(f"{case_id}: answered {plain}, meant {want}")
        for suffix, words, variant in variants:
            outputs = peer_store(variant, sender, envelope, header, now)
            if suffix and ({**outputs, "stored": False} != {**plain, "stored": False} or outputs["stored"]):
                raise SystemExit(f"{case_id}{suffix}: answered {outputs}, not as {plain} with nothing stored")
            inputs = {"state": variant, "from": sender, "envelope": envelope, "now": now}
            made.append(
                {"id": case_id + suffix, "description": description + words, "operation": "peer_store", "inputs": hexed(inputs), "expected": hexed(outputs)},
            )

    plain = envelope_of()
    add("store-held", "An item taken: stored, and answered held (rule 39)", state_of(), plain, "held")
    add("store-production", "Production refuses the route (rule 39, step 1)", state_of(production=True), plain, "refused/not_available")
    add(
        "store-production-first",
        "Production is answered before a missing chain is",
        state_of(production=True, chain="deleted"),
        plain,
        "refused/not_available",
    )
    add("store-gone", "No pinned chain, and the backend says the account was deleted (step 2)", state_of(chain="deleted"), plain, "gone")
    add("store-chain-unread", "No pinned chain, and its read failed: not now, never gone (step 2)", state_of(chain="unread"), plain, "busy")
    add("store-too-large", "An envelope of 65537 bytes (step 5)", state_of(), envelope_of(size=65537), "refused/too_large")
    add("store-largest", "An envelope of 65536 bytes is taken", state_of(), envelope_of(size=65536), "held", hide=False)
    add("store-not-an-envelope", "Bytes that are no envelope's (step 6)", state_of(), (fixed("no envelope", 300), None), "refused/bad_envelope")
    add("store-other-type", "A header of another type", state_of(), envelope_of(header_type="recording"), "refused/bad_envelope")
    add("store-authenticated", "A header marked authenticated", state_of(), envelope_of(auth=True), "refused/bad_envelope")
    add("store-other-use", "A context of another use", state_of(), envelope_of(use="record"), "refused/bad_envelope")
    add("store-other-to", "A context for another account", state_of(), envelope_of(to=BEA), "refused/bad_envelope")
    add("store-other-from", "A context whose from isn't the platform's", state_of(), envelope_of(**{"from": BEA}), "refused/bad_envelope")
    add(
        "store-seventh-member",
        "A context with a seventh member: the kind stays inside the seal",
        state_of(),
        envelope_of(kind="hello"),
        "refused/bad_envelope",
    )
    add("store-short-id", "An id of 15 bytes", state_of(), envelope_of(id=ITEM[:15]), "refused/bad_envelope")
    add("store-exp-at", "An exp at its at", state_of(), envelope_of(at=NOW, exp=NOW), "refused/bad_envelope")
    add("store-exp-7-days", "An exp 604800000 after its at is taken", state_of(), envelope_of(at=NOW, exp=NOW + MAX_LIFE), "held")
    add("store-exp-past-7-days", "An exp 604800001 after its at", state_of(), envelope_of(at=NOW, exp=NOW + MAX_LIFE + 1), "refused/bad_envelope")
    add("store-at-ahead", "An at 300000 ahead of the Sylo's clock is taken", state_of(), envelope_of(at=NOW + AT_AHEAD, exp=NOW + DAY_MS), "held")
    add(
        "store-at-too-far-ahead",
        "An at 300001 ahead of the Sylo's clock",
        state_of(),
        envelope_of(at=NOW + AT_AHEAD + 1, exp=NOW + DAY_MS),
        "refused/bad_envelope",
    )
    add("store-exp-now", "An exp at the Sylo's clock", state_of(), envelope_of(at=NOW - DAY_MS, exp=NOW), "refused/bad_envelope")
    add("store-exp-past", "An exp in the past", state_of(), envelope_of(at=NOW - DAY_MS, exp=NOW - 1), "refused/bad_envelope")

    def turned(at: int) -> dict[str, Value]:
        return {"rotation": 0, "epochs": [{"epoch": 1, "kid": KID_1, "from": LONG_AGO}, {"epoch": 2, "kid": KID_2, "from": at}]}

    add(
        "store-epoch-just-turned",
        "An epoch that stopped being current 119999 ms ago is still taken (step 7)",
        state_of(peers=turned(NOW - 119_999)),
        plain,
        "held",
    )
    add("store-epoch-turned", "An epoch that stopped being current 120001 ms ago", state_of(peers=turned(NOW - 120_001)), plain, "stale_key")
    add(
        "store-epoch-turned-card",
        "The answer carries the account's own card when the Sylo holds it",
        state_of(peers=turned(NOW - 120_001), card=OWN_CARD),
        plain,
        "stale_key",
    )
    add("store-epoch-soon", "An epoch that is current 120000 ms from now is taken already", state_of(peers=turned(NOW + SLACK)), envelope_of(kid=KID_2), "held")
    add("store-epoch-not-yet", "An epoch that is current only 120001 ms from now", state_of(peers=turned(NOW + SLACK + 1)), envelope_of(kid=KID_2), "stale_key")
    rotated = {"rotation": 3, "epochs": [{"epoch": 2, "kid": KID_2, "from": LONG_AGO}, {"epoch": 3, "kid": KID_3, "from": NOW - 1}]}
    add(
        "store-rotated-epoch",
        "An epoch older than the rotation epoch, a moment after the rotation: no two minutes",
        state_of(peers=rotated),
        envelope_of(kid=KID_2),
        "stale_key",
    )
    ahead = {"rotation": 3, "epochs": [{"epoch": 2, "kid": KID_2, "from": LONG_AGO}, {"epoch": 3, "kid": KID_3, "from": NOW + DAY_MS}]}
    add(
        "store-rotation-epoch-ahead",
        "The rotation epoch is taken from its head on, whatever its from says",
        state_of(peers=ahead),
        envelope_of(kid=KID_3),
        "held",
    )
    add(
        "store-rotated-epoch-ahead",
        "And the epoch before it is not, though its from is the latest that has passed",
        state_of(peers=ahead, card=OWN_CARD),
        envelope_of(kid=KID_2),
        "stale_key",
    )
    add("store-no-epoch", "A key id of no epoch", state_of(), envelope_of(kid=KID_3), "stale_key")
    add("store-no-epoch-card", "A key id of no epoch, with the card", state_of(card=OWN_CARD), envelope_of(kid=KID_3), "stale_key")

    seen = [{"from": ANA, "id": ITEM, "exp": NOW + DAY_MS}]
    add(
        "store-again",
        "The same id again while it is held: held, and not stored twice (step 8)",
        state_of(seen=seen, senders=[stored_of(items=1, held=1)], totals=totals_of(items=1, held=1)),
        plain,
        "held",
        hide=False,
    )
    add(
        "store-again-opened",
        "Again after it was opened: the id stays in the seen list until its exp",
        state_of(seen=seen, senders=[stored_of(items=1)], totals=totals_of(items=1)),
        plain,
        "held",
        hide=False,
    )
    add(
        "store-again-other-sender",
        "Another sender's item under the same id is its own",
        state_of(seen=[{"from": BEA, "id": ITEM, "exp": NOW + DAY_MS}]),
        plain,
        "held",
    )
    late = NOW + DAY_MS
    add("store-again-after-exp", "Again after its exp", state_of(), plain, "refused/bad_envelope", now=late)

    hour = [NOW - HOUR_MS + 1 + step for step in range(HOUR_CALLS)]
    add("store-121st-call", "The 121st call of one sender in an hour (step 4)", state_of(senders=[counts_of(calls=hour)]), plain, "busy")
    add(
        "store-121st-call-repeat",
        "A repeated id among them: the hour's calls come before the seen list",
        state_of(senders=[counts_of(calls=hour)], seen=seen),
        plain,
        "busy",
        hide=False,
    )
    add("store-121st-call-too-large", "And before the size", state_of(senders=[counts_of(calls=hour)]), envelope_of(size=65537), "busy", hide=False)
    add("store-hour-passed", "A call an hour old no longer counts", state_of(senders=[counts_of(calls=[NOW - HOUR_MS, *hour[1:]])]), plain, "held")
    add(
        "store-31st-item",
        "The 31st item of one sender in a UTC day (rule 41)",
        state_of(senders=[stored_of(items=30)], totals=totals_of(items=30)),
        plain,
        "busy",
    )
    add("store-30th-item", "The 30th is taken", state_of(senders=[stored_of(items=29)], totals=totals_of(items=29)), plain, "held")
    add(
        "store-new-day",
        "A day's count ends with its UTC day",
        state_of(senders=[stored_of(items=30, day=NOW // DAY_MS - 1)], totals=totals_of(items=300, day=NOW // DAY_MS - 1)),
        plain,
        "held",
    )
    add(
        "store-101st-held",
        "The 101st item of one sender held at once is taken from 1.8",
        state_of(senders=[stored_of(held=100)], totals=totals_of(held=100)),
        plain,
        "held",
    )
    add("store-270th-held", "And the 270th", state_of(senders=[stored_of(held=269)], totals=totals_of(held=269)), plain, "held")
    add("store-271st-held", "The 271st is not", state_of(senders=[stored_of(held=270)], totals=totals_of(held=270)), plain, "busy")
    add("store-301st-item", "The 301st item of everyone in a UTC day", state_of(totals=totals_of(items=300)), plain, "busy")
    add("store-501st-held", "The 501st item held at once is taken from 1.8", state_of(totals=totals_of(held=500)), plain, "held")
    add("store-2700th-held", "And the 2700th", state_of(totals=totals_of(held=2699)), plain, "held")
    add("store-2701st-held", "The 2701st is not", state_of(totals=totals_of(held=2700)), plain, "busy")

    # The bytes held (from 1.8): an item is taken when its own size, added to what is held, comes to a bound exactly, and not one byte past it.
    of_1000, of_999 = envelope_of(size=1000), envelope_of(size=999)

    def one_sender(size: int) -> dict[str, Value]:
        row = stored_of(items=1, held=100, held_bytes=size, held_bytes_charged=size)
        return state_of(senders=[row], totals=totals_of(items=1, held=100, held_bytes=size))

    full = SENDER_HELD_BYTES - 1000
    add("store-sender-bytes", "An item of 1000 bytes that brings one sender's to 6553600", one_sender(full), of_1000, "held")
    add("store-sender-bytes-past", "And one that would bring them a byte past", one_sender(full + 1), of_1000, "busy")
    add("store-sender-bytes-shorter", "Where one a byte shorter is still taken", one_sender(full + 1), of_999, "held")
    add(
        "store-sender-bytes-again",
        "And a repeated id is held again: it comes before the limits",
        {**one_sender(SENDER_HELD_BYTES), "seen": seen},
        plain,
        "held",
        hide=False,
    )
    all_full = ALL_HELD_BYTES - 1000
    add("store-all-bytes", "An item of 1000 bytes that brings everyone's to 65536000", state_of(totals=totals_of(held=1000, held_bytes=all_full)), of_1000, "held")
    add("store-all-bytes-past", "And one that would bring them a byte past", state_of(totals=totals_of(held=1000, held_bytes=all_full + 1)), of_1000, "busy")
    add("store-all-bytes-shorter", "Where one a byte shorter is still taken", state_of(totals=totals_of(held=1000, held_bytes=all_full + 1)), of_999, "held")

    def near(size: int) -> dict[str, Value]:
        """Ana's own 5000 bytes, and `size` of everyone else's."""
        row = stored_of(items=1, held=1, held_bytes=5000, held_bytes_charged=5000)
        return state_of(senders=[row], totals=totals_of(items=1, held=1000, held_bytes=size + 5000))

    add("store-others-bytes", "A sender with the others' bytes near the total: its own count with them, to the byte", near(all_full - 5000), of_1000, "held")
    add("store-others-bytes-past", "And past it by one", near(all_full - 5000 + 1), of_1000, "busy")

    # The envelopes stored, no limit from 1.8: each is an id held.
    add(
        "store-1000th-envelope",
        "With 999 envelopes stored, one more is taken",
        state_of(totals=totals_of(stored=999)),
        plain,
        "held",
    )
    add(
        "store-1001st-envelope",
        "And with 1000 stored: from 1.8 the held numbers alone bound them (rule 41)",
        state_of(totals=totals_of(stored=1000)),
        plain,
        "held",
    )
    add(
        "store-1001st-envelope-repeat",
        "And a repeated id is held again",
        state_of(totals=totals_of(stored=1000), seen=seen),
        plain,
        "held",
        hide=False,
    )

    # Rule 41's hard bound of the senders, answered before anything is counted.
    add(
        "store-sender-table-full",
        "With counts kept for 8192 senders, a sender it keeps none for is answered busy",
        state_of(sender_rows=MAX_SENDERS),
        plain,
        "busy",
    )
    add(
        "store-sender-table-known",
        "And a sender it keeps counts for goes on",
        state_of(sender_rows=MAX_SENDERS, senders=[stored_of(items=1)], totals=totals_of(items=1)),
        plain,
        "held",
    )

    # Rule 40: what a shadow keeps, and what it never touches.
    def blocked(**changed: Value) -> dict[str, Value]:
        return state_of(blocked=[ANA], **changed)

    def shadow(case_id: str, description: str, state: dict[str, Value], want: str, sender: bytes = ANA, sealed: tuple[bytes, Value] = plain) -> None:
        add(case_id, description, state, sealed, want, sender=sender, hide=False)

    shadow("shadow-held", "A blocked sender's item: answered held, and nothing stored", blocked(), "held")
    shadow("shadow-not-admitted", "A sender that isn't admitted is handled as a blocked one", state_of(admitted=[BEA]), "held")
    shadow(
        "shadow-31st-item",
        "A blocked sender's 31st item, while the receiver's own totals show none of its items",
        blocked(senders=[counts_of(items=30)]),
        "busy",
    )
    almost = totals_of(items=290)
    shadow(
        "shadow-total-10th",
        "With 290 items charged that day by others, a blocked sender's 10th is answered held",
        blocked(senders=[counts_of(items=9)], totals=almost),
        "held",
    )
    shadow(
        "shadow-total-11th",
        "And its 11th busy: its answers read what the others charged plus its own count",
        blocked(senders=[counts_of(items=10)], totals=almost),
        "busy",
    )
    bea = envelope_of(**{"from": BEA})
    shadow(
        "shadow-total-others",
        "While another sender's items are still taken: a blocked sender's items are charged to nobody else's total",
        blocked(senders=[counts_of(items=10)], totals=almost),
        "held",
        sender=BEA,
        sealed=bea,
    )
    shadow(
        "shadow-held-kept",
        "Its 270 count as held until each id's exp, whatever a pass did with them: busy, as for any sender, a contact whose items opened among them",
        blocked(senders=[counts_of(held=270, kept=270)]),
        "busy",
    )
    shadow(
        "shadow-held-total",
        "A blocked sender's held count is read with what the others hold, by its own sender",
        blocked(senders=[counts_of(held=1, kept=1)], totals=totals_of(held=2699)),
        "busy",
    )
    shadow(
        "shadow-held-bytes",
        "And its bytes, with those of the others",
        blocked(senders=[counts_of(held=1, kept=1, held_bytes=5000)], totals=totals_of(held=1000, held_bytes=all_full - 5000 + 1)),
        "busy",
        sealed=of_1000,
    )
    shadow(
        "shadow-held-bytes-others",
        "While another sender's item is still taken: a blocked sender's bytes fill nobody else's total",
        blocked(senders=[counts_of(held=1, kept=1, held_bytes=5000)], totals=totals_of(held=1000, held_bytes=all_full)),
        "held",
        sender=BEA,
        sealed=envelope_of(size=1000, **{"from": BEA}),
    )
    shadow(
        "shadow-stored-own",
        "And its envelopes that would be stored, with those the others have stored: taken past 1000 from 1.8",
        blocked(senders=[counts_of(kept=10)], totals=totals_of(stored=990)),
        "held",
    )
    shadow(
        "shadow-stored-others",
        "While another sender's item is still taken: a blocked sender's envelopes fill nobody else's store",
        blocked(senders=[counts_of(kept=10)], totals=totals_of(stored=990)),
        "held",
        sender=BEA,
        sealed=bea,
    )
    shadow("shadow-again", "A repeated id from a blocked sender: held again", blocked(senders=[counts_of(items=1, held=1, kept=1)], seen=seen), "held")
    shadow(
        "shadow-again-full",
        "And held again though its day is full: the id comes before the limits, and no id is let go before its exp",
        blocked(senders=[counts_of(items=30, held=30, kept=30)], seen=seen),
        "held",
    )
    shadow(
        "shadow-blocked-after-5",
        "Blocked after 5 of its items were stored that day: its 25th further item is answered held",
        blocked(senders=[counts_of(items=29)]),
        "held",
    )
    shadow("shadow-blocked-after-5-full", "And its 26th busy, as unblocked, with none of them stored", blocked(senders=[counts_of(items=30)]), "busy")
    shadow("shadow-unblocked", "Unblocked, its counts are what they were", state_of(senders=[counts_of(items=30)]), "busy")
    shadow(
        "shadow-unblocked-id",
        "And an id taken while it was blocked is held again, and not stored now",
        state_of(senders=[counts_of(items=1, held=1, kept=1)], seen=seen),
        "held",
    )
    return made


OPERATIONS = {
    "write_invite_link": lambda i: {"url": write_invite_link(i["host"], i["invite"], i["secret"], i["inviter"], i["first"])},
    "read_invite_link": lambda i: read_invite_link(i["url"], i["link_host"]),
    "invite_keys": lambda i: invite_keys(i["secret"], i["inviter"], i["invite"]),
    "join_proof": lambda i: {"mac": join_proof(i["secret"], i["inviter"], i["invite"], i["redeemer"])},
    "check_join_proof": lambda i: check_join_proof(i["secret"], i["inviter"], i["invite"], i["redeemer"], i["mac"]),
    "accept_proof": lambda i: {"mac": accept_proof(i["secret"], i["inviter"], i["invite"], i["redeemer"], i["first"])},
    "check_accept_proof": lambda i: check_accept_proof(i["secret"], i["inviter"], i["invite"], i["redeemer"], i["first"], i["mac"]),
    "contact_key": lambda i: {"key": contact_key(i["secret"], i["inviter"], i["invite"])},
    "seal_contact_card": lambda i: {"box": seal_contact_card(i["key"], i["invite"], i["n"], i["card"])},
    "open_contact_card": lambda i: open_contact_card(i["key"], i["box"], i["from"], i["to"], i["invite"], i["rev"]),
    "clean_photo": lambda i: {"jpeg": clean_photo(i["picture"])},
    "seal_contact_photo": lambda i: {"box": seal_contact_photo(i["key"], i["invite"], i["n"], i["photo"])},
    "open_contact_photo": lambda i: open_contact_photo(i["key"], i["box"], i["from"], i["to"], i["invite"], i["rev"]),
    "safety_code": lambda i: safety_code(i["account"], i["identity"]),
    "write_item_body": lambda i: {"body": write_item_body(i["kind"], i["members"])},
    "read_item_body": lambda i: {"members": read_item_body(i["kind"], i["body"])},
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


def link_cases() -> list[dict[str, Value]]:
    """Rules 22 and 23 as of 1.6: the form `2`, with the inviter's first id; the form `1` refused as too old."""
    id_text = b64u(INVITE)
    loose_id = id_text[:-1] + {"A": "B", "Q": "R", "g": "h", "w": "x"}[id_text[-1]]
    first_text = b64u(FIRST)
    loose_first = first_text[:-1] + chr(ord(first_text[-1]) + 1)
    write = {"host": PRODUCTION_HOST, "invite": INVITE, "secret": SECRET, "inviter": INVITER, "first": FIRST}
    read = {"link_host": PRODUCTION_HOST}
    form_1 = ".".join(["1", *FRAGMENT.split(".")[1:4]])
    return [
        case("write-person-link", "A person's invite link: form 2, the id, the secret, the inviter and its first id in the fragment", "write_invite_link", write),
        case("write-staging-link", "The same invite on staging's link host", "write_invite_link", {**write, "host": STAGING_HOST}),
        case("write-short-secret", "A secret of 31 bytes is refused", "write_invite_link", {**write, "secret": SECRET[:31]}, "malformed_invite"),
        case("write-long-id", "An invite id of 17 bytes is refused", "write_invite_link", {**write, "invite": INVITE + b"\x00"}, "malformed_invite"),
        case("write-short-inviter", "An inviter of 31 bytes is refused", "write_invite_link", {**write, "inviter": INVITER[:31]}, "malformed_invite"),
        case("write-short-first", "A first id of 31 bytes is refused", "write_invite_link", {**write, "first": FIRST[:31]}, "malformed_invite"),
        case("write-long-first", "A first id of 33 bytes is refused", "write_invite_link", {**write, "first": FIRST + b"\x00"}, "malformed_invite"),
        case("read-person-link", "A person's invite link reads back as written, with the inviter's first id", "read_invite_link", {**read, "url": LINK}),
        case(
            "read-staging-link",
            "A staging build reads a staging link, with its first id",
            "read_invite_link",
            {"url": link_with(FRAGMENT, STAGING_HOST), "link_host": STAGING_HOST},
        ),
        case(
            "read-other-environment",
            "A staging link is not a production build's invite link",
            "read_invite_link",
            {**read, "url": link_with(FRAGMENT, STAGING_HOST)},
            "not_an_invite_link",
        ),
        case("read-pairing-path", "The pairing path is not an invite link", "read_invite_link", {**read, "url": link_with(FRAGMENT, path="/p")}, "not_an_invite_link"),
        case(
            "read-query",
            "A query before the fragment is refused",
            "read_invite_link",
            {**read, "url": link_with(FRAGMENT, path="/i?from=x")},
            "not_an_invite_link",
        ),
        case(
            "read-trailing-slash",
            "A trailing slash on the path is refused",
            "read_invite_link",
            {**read, "url": link_with(FRAGMENT, path="/i/")},
            "not_an_invite_link",
        ),
        case(
            "read-port",
            "A port on the host is refused",
            "read_invite_link",
            {**read, "url": link_with(FRAGMENT, host=f"{PRODUCTION_HOST}:443")},
            "not_an_invite_link",
        ),
        case(
            "read-upper-case-host",
            "A host in upper case is refused",
            "read_invite_link",
            {**read, "url": link_with(FRAGMENT, host=PRODUCTION_HOST.upper())},
            "not_an_invite_link",
        ),
        case("read-http", "A link over http is refused", "read_invite_link", {**read, "url": LINK.replace("https://", "http://", 1)}, "not_an_invite_link"),
        case(
            "read-no-fragment",
            "The invite path with no fragment is not an invite link",
            "read_invite_link",
            {**read, "url": f"https://{PRODUCTION_HOST}/i"},
            "not_an_invite_link",
        ),
        case("read-group-link", "A group link is reserved and its fragment never read", "read_invite_link", {**read, "url": link_with(FRAGMENT, path="/g")}, "groups_not_yet"),
        case(
            "read-group-link-empty",
            "A group link with nothing after the hash is reserved too",
            "read_invite_link",
            {**read, "url": link_with("", path="/g")},
            "groups_not_yet",
        ),
        case(
            "read-group-link-form-1",
            "A group link is reserved before its form is looked at",
            "read_invite_link",
            {**read, "url": link_with(form_1, path="/g")},
            "groups_not_yet",
        ),
        case(
            "read-form-1",
            "A link of form 1, with its four parts, is too old: no build of 1.6 takes one",
            "read_invite_link",
            {**read, "url": link_with(form_1)},
            "invite_too_old",
        ),
        case(
            "read-form-1-five-parts",
            "A link of form 1 with five parts is too old, before any part is read",
            "read_invite_link",
            {**read, "url": link_with(parts_with(0, "1"))},
            "invite_too_old",
        ),
        case(
            "read-form-1-nothing-after",
            "A fragment of 1 alone is too old, before anything after it is read",
            "read_invite_link",
            {**read, "url": link_with("1")},
            "invite_too_old",
        ),
        case(
            "read-version-3",
            "A link of form 3 is a later app's",
            "read_invite_link",
            {**read, "url": link_with(parts_with(0, "3"))},
            "unknown_invite_version",
        ),
        case(
            "read-version-999999999",
            "The highest form a link may name is a later app's",
            "read_invite_link",
            {**read, "url": link_with(parts_with(0, "999999999"))},
            "unknown_invite_version",
        ),
        case(
            "read-version-1000000000",
            "A form of ten digits is no form",
            "read_invite_link",
            {**read, "url": link_with(parts_with(0, "1000000000"))},
            "malformed_invite",
        ),
        case("read-version-0", "Version 0 is no version", "read_invite_link", {**read, "url": link_with(parts_with(0, "0"))}, "malformed_invite"),
        case(
            "read-version-leading-zero",
            "A version with a leading zero is refused",
            "read_invite_link",
            {**read, "url": link_with(parts_with(0, "02"))},
            "malformed_invite",
        ),
        case("read-empty-fragment", "Nothing after the hash", "read_invite_link", {**read, "url": link_with("")}, "malformed_invite"),
        case(
            "read-four-parts",
            "A fragment of form 2 without the first id",
            "read_invite_link",
            {**read, "url": link_with(FRAGMENT.rsplit(".", 1)[0])},
            "malformed_invite",
        ),
        case("read-six-parts", "A fragment of form 2 with a sixth part", "read_invite_link", {**read, "url": link_with(FRAGMENT + ".x")}, "malformed_invite"),
        case(
            "read-padding",
            "Padding after an id is refused",
            "read_invite_link",
            {**read, "url": link_with(parts_with(1, id_text + "=="))},
            "malformed_invite",
        ),
        case(
            "read-standard-alphabet",
            "Base64's + and / are not base64url",
            "read_invite_link",
            {**read, "url": link_with(parts_with(2, "+/" + b64u(SECRET)[2:]))},
            "malformed_invite",
        ),
        case(
            "read-non-canonical-id",
            "An id whose last character carries bits past its 16 bytes is refused",
            "read_invite_link",
            {**read, "url": link_with(parts_with(1, loose_id))},
            "malformed_invite",
        ),
        case(
            "read-short-inviter",
            "An inviter of 31 bytes is refused",
            "read_invite_link",
            {**read, "url": link_with(parts_with(3, b64u(INVITER[:31])))},
            "malformed_invite",
        ),
        case(
            "read-short-first",
            "A first id of 31 bytes is refused",
            "read_invite_link",
            {**read, "url": link_with(parts_with(4, b64u(FIRST[:31])))},
            "malformed_invite",
        ),
        case(
            "read-long-first",
            "A first id of 33 bytes is refused",
            "read_invite_link",
            {**read, "url": link_with(parts_with(4, b64u(FIRST + b"\x00")))},
            "malformed_invite",
        ),
        case(
            "read-non-canonical-first",
            "A first id whose last character carries bits past its 32 bytes is refused",
            "read_invite_link",
            {**read, "url": link_with(parts_with(4, loose_first))},
            "malformed_invite",
        ),
        case(
            "read-edited-inviter",
            "A link whose inviter was edited still reads: the keys it derives are what fail",
            "read_invite_link",
            {**read, "url": link_with(parts_with(3, b64u(EDITED_INVITER)))},
        ),
        case(
            "read-edited-first",
            "A link whose first id was edited still reads: the redeemer's check of the inviter's line is what fails",
            "read_invite_link",
            {**read, "url": link_with(parts_with(4, b64u(flip(FIRST, 0))))},
        ),
    ]


def key_and_proof_cases() -> list[dict[str, Value]]:
    """Rules 25 to 29 and 54: an invite's keys, its contact key, and the join proofs of 1.0 and 1.6."""
    proof = join_proof(SECRET, INVITER, INVITE, REDEEMER)
    edited_proof = join_proof(SECRET, EDITED_INVITER, INVITE, REDEEMER)
    accepted = accept_proof(SECRET, INVITER, INVITE, REDEEMER, REDEEMER_FIRST)
    edited_accepted = accept_proof(SECRET, EDITED_INVITER, INVITE, REDEEMER, REDEEMER_FIRST)
    keys = {"secret": SECRET, "inviter": INVITER, "invite": INVITE}
    join = {**keys, "redeemer": REDEEMER}
    accept = {**join, "first": REDEEMER_FIRST}
    derived = invite_keys(SECRET, INVITER, INVITE)
    if contact_key(SECRET, INVITER, INVITE) in (derived["lookup_key"], derived["mac_key"], derived["lookup"]):
        raise SystemExit("the contact key is one of the invite's other keys")
    return [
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
        case("contact-key-person", "The contact key of an invite, which is none of its lookup key, lookup and MAC key", "contact_key", keys),
        case(
            "contact-key-second-invite",
            "The contact key of a second invite, of another secret, inviter and id",
            "contact_key",
            {"secret": SECOND_SECRET, "inviter": REDEEMER, "invite": OTHER_INVITE},
        ),
        case("contact-key-edited-inviter", "An edited inviter derives another contact key", "contact_key", {**keys, "inviter": EDITED_INVITER}),
        case("contact-key-other-id", "Another id derives another contact key", "contact_key", {**keys, "invite": OTHER_INVITE}),
        case("contact-key-short-id", "An invite id of 15 bytes is refused", "contact_key", {**keys, "invite": INVITE[:15]}, "malformed_invite"),
        case("contact-key-short-secret", "A secret of 31 bytes is refused", "contact_key", {**keys, "secret": SECRET[:31]}, "malformed_invite"),
        case("join-proof", "The 1.0 join proof: the MAC over the inviter, the id and the redeemer", "join_proof", join),
        case("join-proof-other-redeemer", "Another redeemer's proof for the same invite differs", "join_proof", {**join, "redeemer": OTHER_REDEEMER}),
        case("join-proof-short-redeemer", "A redeemer of 31 bytes is refused", "join_proof", {**join, "redeemer": REDEEMER[:31]}, "malformed_invite"),
        case("check-join-proof", "The inviter checks a 1.0 proof", "check_join_proof", {**join, "mac": proof}),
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
        case("check-other-id", "A proof checked against another invite fails", "check_join_proof", {**join, "invite": OTHER_INVITE, "mac": proof}, "bad_join_proof"),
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
        case(
            "check-join-accept-proof",
            "A 1.6 proof is no 1.0 proof: the two tags never pass for each other",
            "check_join_proof",
            {**join, "mac": accepted},
            "bad_join_proof",
        ),
        case("accept-proof", "The join proof from 1.6: the MAC over the inviter, the id, the redeemer and its first id", "accept_proof", accept),
        case("accept-proof-other-first", "Another first id gives another proof", "accept_proof", {**accept, "first": flip(REDEEMER_FIRST, 0)}),
        case(
            "accept-proof-short-first",
            "A first id of 31 bytes is refused",
            "accept_proof",
            {**accept, "first": REDEEMER_FIRST[:31]},
            "malformed_invite",
        ),
        case("check-accept-proof", "The inviter checks the redeemer's proof with the first id the redemption names", "check_accept_proof", {**accept, "mac": accepted}),
        case(
            "check-accept-other-redeemer",
            "A proof checked against another redeemer fails",
            "check_accept_proof",
            {**accept, "redeemer": OTHER_REDEEMER, "mac": accepted},
            "bad_join_proof",
        ),
        case(
            "check-accept-other-id",
            "A proof checked against another invite fails",
            "check_accept_proof",
            {**accept, "invite": OTHER_INVITE, "mac": accepted},
            "bad_join_proof",
        ),
        case(
            "check-accept-edited-inviter",
            "A proof made from a link whose inviter was edited fails at the real inviter",
            "check_accept_proof",
            {**accept, "mac": edited_accepted},
            "bad_join_proof",
        ),
        case(
            "check-accept-changed-first",
            "A proof checked against a first id with one byte changed fails: the backend can't name another line",
            "check_accept_proof",
            {**accept, "first": flip(REDEEMER_FIRST, 31), "mac": accepted},
            "bad_join_proof",
        ),
        case(
            "check-accept-join-proof",
            "The 1.0 proof of the same invite and redeemer is no 1.6 proof",
            "check_accept_proof",
            {**accept, "mac": proof},
            "bad_join_proof",
        ),
        case("check-accept-short-mac", "A proof of 31 bytes fails", "check_accept_proof", {**accept, "mac": accepted[:31]}, "bad_join_proof"),
        case(
            "check-accept-short-first",
            "A first id of 31 bytes is refused before any MAC is computed",
            "check_accept_proof",
            {**accept, "first": REDEEMER_FIRST[:31], "mac": accepted},
            "malformed_invite",
        ),
    ]


SAM_NAME = "Sam"
AT = 1_800_000_000_000
CARD_N = fixed("card n", N_BYTES)


def card_cases() -> list[dict[str, Value]]:
    """Rules 55 and 56: a card sealed in its box under the pair's contact key, opened again, and every refusal."""
    key = contact_key(SECRET, INVITER, INVITE)
    other_key = contact_key(SECRET, INVITER, OTHER_INVITE)
    invite_card = {"v": 1, "from": INVITER, "to": NO_READER, "rev": 0, "name": SAM_NAME, "creature": "fox", "at": AT}
    contact = {"v": 1, "from": REDEEMER, "to": INVITER, "rev": 1, "name": "Hamed", "creature": "hedgehog", "at": AT + 1}
    with_birthday = {**contact, "birthday": "1990-07-14"}
    seal = {"key": key, "invite": INVITE, "n": CARD_N}
    invite_box = seal_contact_card(key, INVITE, CARD_N, invite_card)
    contact_box = seal_contact_card(key, INVITE, CARD_N, contact)
    birthday_box = seal_contact_card(key, INVITE, CARD_N, with_birthday)
    opening = {"key": key, "box": contact_box, "from": REDEEMER, "to": INVITER, "invite": INVITE, "rev": 1}

    def sealed_of(plaintext: bytes, rev: int = 1) -> bytes:
        return box_of(key, INVITE, CARD_N, plaintext, REDEEMER, INVITER, rev)

    def box_with(**members: Value) -> bytes:
        box = decode_cbor(contact_box)
        box.update(members)
        return cbor(box)

    sealed = decode_cbor(contact_box)["sealed"]
    # A box of exactly 1025 bytes, well formed: its sealed made as long as that takes.
    padded = cbor({"v": 1, "n": CARD_N, "sealed": bytes(1025 - len(cbor({"v": 1, "n": CARD_N, "sealed": b""})) - 2)})
    if len(padded) != 1025:
        raise SystemExit(f"the box of 1025 bytes is {len(padded)}")
    contact_cbor = cbor(contact)
    loose_card = b"\xb8\x07" + contact_cbor[1:]
    loose_box = b"\xb9\x00\x03" + contact_box[1:]
    long_name = "\U0001f994" * 64

    def refused(case_id: str, description: str, **changed: Value) -> dict[str, Value]:
        return case(case_id, description, "seal_contact_card", {**seal, "card": {**contact, **changed}}, "malformed_card")

    def opened(case_id: str, description: str, error: str | None = None, **changed: Value) -> dict[str, Value]:
        return case(case_id, description, "open_contact_card", {**opening, **changed}, error)

    names = [
        ("u202e", "\u202e", "a right-to-left override"),
        ("u200e", "\u200e", "a left-to-right mark"),
        ("u2066", "\u2066", "a left-to-right isolate"),
        ("u061c", "\u061c", "an Arabic letter mark"),
        ("u200b", "\u200b", "a zero-width space"),
        ("u2060", "\u2060", "a word joiner"),
        ("ufeff", "\ufeff", "a zero-width no-break space"),
        ("u2028", "\u2028", "a line separator"),
        ("u0007", "\u0007", "a control character"),
    ]
    return [
        case("seal-invite-card", "An invite card: no reader yet, rev 0, sealed under the contact key", "seal_contact_card", {**seal, "card": invite_card}),
        case("seal-contact-card", "A contact card of rev 1, without a birthday", "seal_contact_card", {**seal, "card": contact}),
        case("seal-contact-card-birthday", "A contact card of rev 1 with a birthday", "seal_contact_card", {**seal, "card": with_birthday}),
        opened(
            "open-invite-card",
            "An invite card opens with no reader and rev 0",
            box=invite_box,
            **{"from": INVITER, "to": NO_READER, "rev": 0},
        ),
        opened("open-contact-card", "A contact card opens for its reader with its writer, invite and rev"),
        opened("open-contact-card-birthday", "A contact card with a birthday opens with it", box=birthday_box),
        opened("open-other-to", "Opened for another reader, a box is refused", "bad_contact_card", to=OTHER_REDEEMER),
        opened("open-other-from", "Opened as another writer's, a box is refused", "bad_contact_card", **{"from": OTHER_REDEEMER}),
        opened("open-other-invite", "Opened under another invite's id, a box is refused", "bad_contact_card", invite=OTHER_INVITE),
        opened("open-other-rev", "Opened at another rev, a box is refused", "bad_contact_card", rev=2),
        opened("open-invite-card-as-contact", "An invite card is no contact card of rev 0 to a reader", "bad_contact_card", box=invite_box, **{"from": INVITER, "rev": 0}),
        opened("open-changed-sealed", "A box with one byte of sealed changed is refused", "bad_contact_card", box=box_with(sealed=flip(sealed, len(sealed) - 1))),
        opened("open-other-key", "A box under another contact key is refused", "bad_contact_card", key=other_key),
        opened("open-short-sealed", "A sealed shorter than its tag doesn't open", "bad_contact_card", box=box_with(sealed=sealed[:15])),
        opened("open-box-1025", "A box of 1025 bytes is refused before it is read", "malformed_card", box=padded),
        opened("open-box-short-n", "A box whose n is 31 bytes is refused", "malformed_card", box=box_with(n=CARD_N[:31])),
        opened("open-box-fourth-member", "A box with a fourth member is refused", "malformed_card", box=box_with(w=0)),
        opened("open-box-v-2", "A box of v 2 is refused", "malformed_card", box=box_with(v=2)),
        opened("open-box-not-canonical", "A box whose map length takes more bytes than it needs is refused", "malformed_card", box=loose_box),
        opened("open-short-key", "A contact key of 31 bytes is refused", "malformed_card", key=key[:31]),
        opened("open-rev-2-32", "A rev past 2^32 - 1 is refused", "malformed_card", rev=2**32),
        opened(
            "open-card-other-rev",
            "A box whose card says another rev than the box was sealed for is refused",
            "bad_contact_card",
            box=sealed_of(cbor({**contact, "rev": 2})),
        ),
        opened(
            "open-card-other-to",
            "A box whose card names another reader than the box was sealed for is refused",
            "bad_contact_card",
            box=sealed_of(cbor({**contact, "to": OTHER_REDEEMER})),
        ),
        opened(
            "open-card-member-more",
            "A card with a member more than rule 55's is refused",
            "malformed_card",
            box=sealed_of(cbor({**contact, "photo": b"\x01"})),
        ),
        opened(
            "open-card-member-missing",
            "A card without its creature is refused",
            "malformed_card",
            box=sealed_of(cbor({key: value for key, value in contact.items() if key != "creature"})),
        ),
        opened("open-card-v-2", "A card of v 2 is refused", "malformed_card", box=sealed_of(cbor({**contact, "v": 2}))),
        opened("open-card-not-canonical", "A card whose map length takes more bytes than it needs is refused", "malformed_card", box=sealed_of(loose_card)),
        opened("open-card-not-a-map", "A card that is no map is refused", "malformed_card", box=sealed_of(cbor([1]))),
        refused("seal-name-65", "A name of 65 code points is refused", name="a" * 65),
        refused("seal-name-empty", "An empty name is refused", name=""),
        refused("seal-name-not-nfc", "A name not in NFC is refused", name="Zoe\u0308"),
        *[refused(f"seal-name-{label}", f"A name holding {words} is refused", name=f"Sam{char}") for label, char, words in names],
        refused("seal-name-ending-space", "A name ending in a space is refused", name="Sam "),
        refused("seal-name-starting-space", "A name starting with a no-break space is refused", name="\u00a0Sam"),
        refused("seal-creature-not-a-name", "A creature that isn't a name is refused", creature="Hedgehog"),
        refused("seal-creature-33", "A creature of 33 characters is refused", creature="a" * 33),
        refused("seal-rev-2-32", "A rev of 2^32 is refused", rev=2**32),
        refused("seal-birthday-02-30", "No 30 February", birthday="02-30"),
        refused("seal-birthday-2026-02-29", "No 29 February in 2026", birthday="2026-02-29"),
        refused("seal-birthday-year-0", "No year 0", birthday="0000-01-01"),
        refused("seal-birthday-13-01", "No thirteenth month", birthday="13-01"),
        refused("seal-birthday-1-1", "A month and day of one digit each are refused", birthday="1-1"),
        refused("seal-contact-card-no-reader", "A contact card of rev 1 always names its reader", to=NO_READER),
        case(
            "seal-invite-card-with-reader",
            "An invite card of rev 0 has no reader yet",
            "seal_contact_card",
            {**seal, "card": {**invite_card, "to": REDEEMER}},
            "malformed_card",
        ),
        case("seal-short-n", "An n of 31 bytes is refused", "seal_contact_card", {**seal, "n": CARD_N[:31], "card": contact}, "malformed_card"),
        case("seal-short-key", "A contact key of 31 bytes is refused", "seal_contact_card", {**seal, "key": key[:31], "card": contact}, "malformed_card"),
        case("seal-name-64-four-byte", "A name of 64 code points of four bytes each is taken", "seal_contact_card", {**seal, "card": {**contact, "name": long_name}}),
        opened(
            "open-name-64-four-byte",
            "And opens again",
            box=seal_contact_card(key, INVITE, CARD_N, {**contact, "name": long_name}),
        ),
        case("seal-creature-dragon", "A creature no device offers is taken: a reader draws it as the hedgehog", "seal_contact_card", {**seal, "card": {**contact, "creature": "dragon"}}),
        case("seal-birthday-02-29", "02-29 with no year is taken, read as in a leap year", "seal_contact_card", {**seal, "card": {**contact, "birthday": "02-29"}}),
        case("seal-rev-highest", "The highest rev, 2^32 - 1, is taken", "seal_contact_card", {**seal, "card": {**contact, "rev": MAX_REV}}),
    ]


# Two pictures of a real encoder (libjpeg-turbo), each with its JFIF segment: 16 by 16 in colour, and 8 by 8 in grey.
COLOUR_PICTURE = bytes.fromhex(
    "ffd8ffe000104a46494600010100000100010000ffdb004300140e0f120f0d14121012171514181e32211e1c1c1e3d2c2e243249404c4b4740464550"
    "5a736250556d5645466488656d777b8182814e608d978c7d96737e817cffdb0043011517171e1a1e3b21213b7c5346537c7c7c7c7c7c7c7c7c7c7c7c"
    "7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7cffc00011080010001003012200021101031101ffc400"
    "1f0000010501010101010100000000000000000102030405060708090a0bffc400b5100002010303020403050504040000017d010203000411051221"
    "31410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a53545556"
    "5758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6"
    "c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffc4001f0100030101010101010101010000000000000102030405"
    "060708090a0bffc400b51100020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c109233352f015"
    "6272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a828384"
    "85868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9ea"
    "f2f3f4f5f6f7f8f9faffda000c03010002110311003f00c486d3daaf4369ed57a1b4f6abd0da7b53a9880c1e28ffd9"
)
GREY_PICTURE = bytes.fromhex(
    "ffd8ffe000104a46494600010100000100010000ffdb004300140e0f120f0d14121012171514181e32211e1c1c1e3d2c2e243249404c4b4740464550"
    "5a736250556d5645466488656d777b8182814e608d978c7d96737e817cffc0000b080008000801011100ffc400140001000000000000000000000000"
    "00000003ffc4001810000203000000000000000000000000000004052231ffda0008010100003f0014e2b2a7ffd9"
)
PHOTO_N = fixed("photo n", N_BYTES)


def segment(code: int, payload: bytes) -> bytes:
    return bytes([0xFF, code]) + (len(payload) + 2).to_bytes(2, "big") + payload


def dqt(named: int = 0, entry: int = 16) -> bytes:
    return segment(0xDB, bytes([named]) + bytes([entry]) * 64)


def dht(named: int, counts: bytes = b"\x00\x01", symbols: int | None = None) -> bytes:
    return segment(0xC4, bytes([named]) + counts.ljust(16, b"\x00") + bytes(sum(counts) if symbols is None else symbols))


def sof(high: int = 8, wide: int = 8, components: tuple[bytes, ...] = (b"\x01\x11\x00",), precision: int = 8, code: int = 0xC0) -> bytes:
    return segment(code, bytes([precision]) + high.to_bytes(2, "big") + wide.to_bytes(2, "big") + bytes([len(components)]) + b"".join(components))


def sos(header: bytes = b"\x01\x01\x00\x00\x3f\x00", data: bytes = b"\x12\xff\x00\x34") -> bytes:
    return segment(0xDA, header) + data


def photo_cases() -> list[dict[str, Value]]:
    """Rules 61 and 62: a picture made clean or refused, a photo sealed in its box and opened again, and every refusal."""
    soi, eoi = b"\xff\xd8", b"\xff\xd9"
    plain = {"soi": soi, "dqt": dqt(), "dc": dht(0x00), "ac": dht(0x10), "sof": sof(), "sos": sos(), "eoi": eoi}

    def picture(before: dict[str, bytes] | None = None, **changed: bytes) -> bytes:
        """A clean picture made by hand, with parts changed, or with bytes put before one."""
        parts = {**plain, **changed}
        return b"".join((before or {}).get(name, b"") + part for name, part in parts.items())

    def cleaned(case_id: str, description: str, given: bytes) -> dict[str, Value]:
        return case(f"clean-{case_id}", description, "clean_photo", {"picture": given})

    def unclean(case_id: str, description: str, given: bytes) -> dict[str, Value]:
        return case(f"clean-{case_id}", description, "clean_photo", {"picture": given}, "malformed_photo")

    turns = b"".join(bytes([0x55, 0xFF, 0xD0 + turn % 8]) for turn in range(10)) + b"\x55"
    interval = segment(0xDD, b"\x00\x01")
    thumbnail = segment(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x01\x01" + b"\x7f" * 3)
    whole = picture()
    three = (b"\x01\x22\x00", b"\x02\x11\x00", b"\x03\x11\x00")
    made = [
        cleaned("colour", "A real encoder's picture of three components loses its JFIF segment and nothing else", COLOUR_PICTURE),
        cleaned("grey", "A real encoder's picture of one component", GREY_PICTURE),
        cleaned("already", "A clean picture is given back byte for byte", whole),
        cleaned("restarts", "Restart markers in turn, D0 again after D7, under an interval", picture({"dqt": interval}, sos=sos(data=turns))),
        cleaned("jfif-thumbnail", "An APP0 holding a thumbnail is dropped", picture({"dqt": thumbnail})),
        cleaned("jfxx", "A JFXX segment holding a second picture is dropped", picture({"dqt": segment(0xE0, b"JFXX\x00\x10" + GREY_PICTURE)})),
        cleaned("app1", "An APP1, where a place and a camera are kept, is dropped", picture({"dqt": segment(0xE1, b"Exif\x00\x00words")})),
        cleaned("app2", "An APP2 is dropped", picture({"sof": segment(0xE2, b"ICC_PROFILE\x00")})),
        cleaned("app15", "An APP15 is dropped", picture({"sos": segment(0xEF, b"")})),
        cleaned("comment", "A comment is dropped", picture({"dc": segment(0xFE, b"words")})),
        cleaned("fill", "Fill bytes before a marker are dropped, before the end too", picture({"ac": b"\xff\xff", "eoi": b"\xff"})),
        cleaned("after-end", "What follows the end is dropped", whole + b"MPF" + GREY_PICTURE),
        cleaned("full-code", "A Huffman code used up whole is not over-full", picture(dc=dht(0x00, b"\x02"))),
        cleaned("sides-512", "A picture of 512 by 512", picture(sof=sof(512, 512))),
        cleaned("two-tables", "Two quantization tables in one segment", picture(dqt=segment(0xDB, b"\x00" + b"\x01" * 64 + b"\x01" + b"\x02" * 64))),
        cleaned("one-component-factors", "One component alone, with factors of 4 and 4", picture(sof=sof(components=(b"\x01\x44\x00",)))),
        cleaned("over-16384", "Clean bytes over 16384 are given, for the device to lower the quality", picture(sos=sos(data=b"\x55" * 16384))),
        unclean("empty", "No bytes", b""),
        unclean("png", "A PNG", b"\x89PNG\r\n\x1a\n"),
        unclean("before-soi", "A byte before SOI", b"\x00" + whole),
        unclean("cut-segment", "A picture cut short in a segment", whole[:20]),
        unclean("cut-scan", "A picture cut short in its scan", whole[:-2]),
        unclean("no-sos", "No scan", picture(sos=b"")),
        unclean("no-data", "A scan with no data", picture(sos=sos(data=b""))),
        unclean("two-frames", "Two frames", picture({"sos": sof()})),
        unclean("two-scans", "Two scans", picture({"eoi": sos()})),
        unclean("table-after-scan", "A table after the scan", picture({"eoi": dqt()})),
        unclean("app-after-scan", "An application segment after the scan", picture({"eoi": segment(0xE1, b"words")})),
        unclean("dnl", "A DNL, which would give the height again", picture({"eoi": segment(0xDC, b"\xff\xff")})),
        unclean("jpg7", "A JPGn segment", picture({"sof": segment(0xF7, b"words")})),
        unclean("reserved", "A reserved segment", picture({"sof": segment(0x02, b"words")})),
        unclean("sof1", "An extended frame", picture(sof=sof(code=0xC1))),
        unclean("sof2", "A progressive frame", picture(sof=sof(code=0xC2))),
        unclean("sof9", "An arithmetic-coded frame", picture(sof=sof(code=0xC9))),
        unclean("precision-12", "12 bits a sample", picture(sof=sof(precision=12))),
        unclean("two-components", "Two components", picture(sof=sof(components=three[:2]), sos=sos(b"\x02\x01\x00\x02\x00\x00\x3f\x00"))),
        unclean(
            "four-components",
            "Four components, each scanned",
            picture(sof=sof(components=(b"\x01\x11\x00", *three[1:], b"\x04\x11\x00")), sos=sos(b"\x04\x01\x00\x02\x00\x03\x00\x04\x00\x00\x3f\x00")),
        ),
        unclean(
            "one-id-twice",
            "Two components of one id, each scanned",
            picture(sof=sof(components=(three[0], three[1], three[1])), sos=sos(b"\x03\x01\x00\x02\x00\x02\x00\x00\x3f\x00")),
        ),
        unclean("factor-0", "A sampling factor of 0", picture(sof=sof(components=(b"\x01\x10\x00",)))),
        unclean("factor-5", "A sampling factor of 5", picture(sof=sof(components=(b"\x01\x51\x00",)))),
        unclean(
            "factors-11",
            "Three components whose factors come to 11",
            picture(sof=sof(components=(b"\x01\x42\x00", b"\x02\x11\x00", b"\x03\x12\x00")), sos=sos(b"\x03\x01\x00\x02\x00\x03\x00\x00\x3f\x00")),
        ),
        unclean("fill-in-scan", "FF FF 00 in the scan: fill bytes with no marker after them", picture(sos=sos(data=b"\x55\xff\xff\x00\x55"))),
        unclean("height-0", "A height of 0", picture(sof=sof(high=0))),
        unclean("width-513", "A width of 513", picture(sof=sof(wide=513))),
        unclean("dqt-16-bit", "A quantization table of 16-bit entries", picture(dqt=dqt(0x10))),
        unclean("dqt-entry-0", "A quantization entry of 0", picture(dqt=dqt(entry=0))),
        unclean("dqt-missing", "A quantization table the frame names, never given", picture(dqt=dqt(1))),
        unclean("dht-over-full", "A Huffman code over-full at two bits", picture(dc=dht(0x00, b"\x01\x03"))),
        unclean("dht-empty", "A Huffman table of no symbols", picture(dc=dht(0x00, b""))),
        unclean("dht-id-2", "A Huffman table of id 2, beside the ones the scan names", picture({"dc": dht(0x02)})),
        unclean("dht-missing", "A Huffman table the scan names, never given", picture(ac=dht(0x11))),
        unclean("dht-long", "A segment longer than its contents need", picture(dc=dht(0x00, b"\x01", 2))),
        unclean(
            "sos-order",
            "A scan out of the frame's order",
            picture(sof=sof(components=three), sos=sos(b"\x03\x02\x00\x01\x00\x03\x00\x00\x3f\x00")),
        ),
        unclean("sos-se", "A scan that ends at 62", picture(sos=sos(b"\x01\x01\x00\x00\x3e\x00"))),
        unclean("restart-no-interval", "A restart marker with no interval", picture(sos=sos(data=turns))),
        unclean("restart-turn", "A restart marker out of turn", picture({"dqt": interval}, sos=sos(data=b"\x55\xff\xd1\x55"))),
        unclean("restart-fill", "A fill byte before a restart marker in the scan", picture({"dqt": interval}, sos=sos(data=b"\x55\xff\xff\xd0\x55"))),
        unclean("restart-undone", "An interval of 1 and then of 0: the last one counts", picture({"dqt": interval + segment(0xDD, b"\x00\x00")}, sos=sos(data=turns))),
        unclean("dri-long", "An interval of three bytes", picture({"dqt": segment(0xDD, b"\x00\x01\x00")})),
        unclean("length-1", "A length that doesn't count itself", picture({"dqt": b"\xff\xe1\x00\x01"})),
        unclean("length-past", "A segment whose length passes the end", picture({"dqt": b"\xff\xe1\xff\xff"})),
    ]
    key, other_key = contact_key(SECRET, INVITER, INVITE), contact_key(SECRET, INVITER, OTHER_INVITE)
    jpeg = clean_photo(GREY_PICTURE)
    photo = {"v": 1, "from": REDEEMER, "to": INVITER, "rev": 3, "jpeg": jpeg, "at": AT}
    removed = {name: value for name, value in photo.items() if name != "jpeg"}

    def of_size(size: int) -> bytes:
        return picture(sos=sos(data=b"\x55" * (size - len(picture(sos=sos(data=b""))))))

    seal = {"key": key, "invite": INVITE, "n": PHOTO_N}
    box = seal_contact_photo(key, INVITE, PHOTO_N, photo)
    opening = {"key": key, "box": box, "from": REDEEMER, "to": INVITER, "invite": INVITE, "rev": 3}
    sealed = decode_cbor(box)["sealed"]

    def sealed_of(plaintext: bytes) -> bytes:
        return photo_box_of(key, INVITE, PHOTO_N, plaintext, REDEEMER, INVITER, 3)

    def refused(case_id: str, description: str, **changed: Value) -> dict[str, Value]:
        return case(f"seal-photo-{case_id}", description, "seal_contact_photo", {**seal, "photo": {**photo, **changed}}, "malformed_photo")

    def opened(case_id: str, description: str, error: str | None = None, **changed: Value) -> dict[str, Value]:
        return case(f"open-photo-{case_id}", description, "open_contact_photo", {**opening, **changed}, error)

    padded = cbor({"v": 1, "n": PHOTO_N, "sealed": bytes(16897 - len(cbor({"v": 1, "n": PHOTO_N, "sealed": b""})) - 2)})
    if len(padded) != 16897:
        raise SystemExit(f"the photo box of 16897 bytes is {len(padded)}")
    card = {"v": 1, "from": REDEEMER, "to": INVITER, "rev": 3, "name": "Hamed", "creature": "hedgehog", "at": AT}
    boxes = [
        case("seal-photo", "A photo sealed under the contact key", "seal_contact_photo", {**seal, "photo": photo}),
        case("seal-photo-removed", "A photo taken away: no jpeg", "seal_contact_photo", {**seal, "photo": removed}),
        case("seal-photo-16384", "A clean JPEG of 16384 bytes", "seal_contact_photo", {**seal, "photo": {**photo, "jpeg": of_size(16384)}}),
        refused("16385", "A clean JPEG of 16385 bytes", jpeg=of_size(16385)),
        refused("unclean", "A picture with its application segment still in it", jpeg=GREY_PICTURE),
        refused("empty", "A jpeg of no bytes", jpeg=b""),
        refused("rev-0", "A photo of rev 0", rev=0),
        refused("rev-past", "A photo of rev 2^32", rev=MAX_REV + 1),
        refused("no-reader", "A photo always names its reader", to=NO_READER),
        case("seal-photo-short-n", "An n of 31 bytes", "seal_contact_photo", {**seal, "n": PHOTO_N[:31], "photo": photo}, "malformed_photo"),
        case("seal-photo-short-key", "A contact key of 31 bytes", "seal_contact_photo", {**seal, "key": key[:31], "photo": photo}, "malformed_photo"),
        opened("whole", "A photo opens for its reader with its writer, invite and rev"),
        opened("removed", "A photo taken away opens with no jpeg", box=seal_contact_photo(key, INVITE, PHOTO_N, removed)),
        opened("other-to", "Opened for another reader", "bad_contact_photo", to=OTHER_REDEEMER),
        opened("other-from", "Opened as another writer's", "bad_contact_photo", **{"from": OTHER_REDEEMER}),
        opened("other-invite", "Opened under another invite's id", "bad_contact_photo", invite=OTHER_INVITE),
        opened("other-rev", "Opened at another rev", "bad_contact_photo", rev=2),
        opened("other-key", "Opened under another contact key", "bad_contact_photo", key=other_key),
        opened("rev-0", "Opened at rev 0", "malformed_photo", rev=0),
        opened("rev-past", "Opened at rev 2^32", "malformed_photo", rev=MAX_REV + 1),
        opened("changed-sealed", "One byte of sealed changed", "bad_contact_photo", box=cbor({"v": 1, "n": PHOTO_N, "sealed": flip(sealed, len(sealed) - 1)})),
        opened("short-sealed", "A sealed shorter than its tag", "bad_contact_photo", box=cbor({"v": 1, "n": PHOTO_N, "sealed": sealed[:15]})),
        opened("card-box", "A card's box is no photo box", "bad_contact_photo", box=seal_contact_card(key, INVITE, PHOTO_N, card)),
        opened("16897", "A box of 16897 bytes", "malformed_photo", box=padded),
        opened("box-member", "A box with a member more", "malformed_photo", box=cbor({"v": 1, "n": PHOTO_N, "sealed": sealed, "words": 1})),
        opened("photo-member", "A photo with a member more", "malformed_photo", box=sealed_of(cbor({**photo, "words": "hi"}))),
        opened("photo-unclean", "A photo whose picture isn't clean", "malformed_photo", box=sealed_of(cbor({**photo, "jpeg": GREY_PICTURE}))),
        opened("photo-other-rev", "A photo that says another rev than its box was sealed for", "bad_contact_photo", box=sealed_of(cbor({**photo, "rev": 4}))),
        case(
            "open-card-photo-box",
            "A photo box is no card's box",
            "open_contact_card",
            {**opening, "box": seal_contact_photo(key, INVITE, PHOTO_N, removed)},
            "bad_contact_card",
        ),
    ]
    return [*made, *boxes]


def safety_cases() -> list[dict[str, Value]]:
    """Rule 33: the safety code, six groups of five digits."""
    account, identity = fixed("safety account", ACCOUNT_BYTES), fixed("safety identity", 32)
    other_account, other_identity = fixed("another safety account", ACCOUNT_BYTES), fixed("another safety identity", 32)
    # A fixed identity whose code has a group with a leading zero, found by counting labels.
    zeroed = next(
        candidate
        for candidate in (fixed(f"safety identity with a leading zero {count}", 32) for count in range(1000))
        if any(group.startswith("0") for group in safety_code(account, candidate)["text"].split(" "))
    )
    return [
        case("safety-code", "An account's safety code and its text", "safety_code", {"account": account, "identity": identity}),
        case("safety-code-other-account", "Another account's code", "safety_code", {"account": other_account, "identity": other_identity}),
        case("safety-code-other-identity", "The same account under another identity has another code", "safety_code", {"account": account, "identity": other_identity}),
        case("safety-code-leading-zeros", "A group below 10000 is written with its leading zeros", "safety_code", {"account": account, "identity": zeroed}),
        case(
            "safety-code-short-account",
            "An account id of 31 bytes is refused",
            "safety_code",
            {"account": account[:31], "identity": identity},
            "malformed_input",
        ),
        case(
            "safety-code-long-identity",
            "An identity key of 33 bytes is refused",
            "safety_code",
            {"account": account, "identity": identity + b"\x00"},
            "malformed_input",
        ),
    ]


# Each end of each range rule 64 refuses in a text, the line feed's neighbours, the tab and the carriage return.
ITEM_EDGES = [0x00, 0x09, 0x0B, 0x0D, 0x1F, 0x7F, 0x85, 0x9F, 0x2028, 0x2029, 0x202A, 0x202E, 0x2066, 0x2069]


def item_cases() -> list[dict[str, Value]]:
    """Rule 64: the bodies of the items with words, each refusal with nothing else wrong with it."""
    about = fixed("item answered", ID_BYTES)
    bad = "malformed_item_body"

    def write(case_id: str, description: str, kind: str, members: dict[str, Value], error: str | None = None) -> dict[str, Value]:
        return case(f"write-item-{case_id}", description, "write_item_body", {"kind": kind, "members": members}, error)

    def read(case_id: str, description: str, kind: str, body: bytes, error: str | None = None) -> dict[str, Value]:
        return case(f"read-item-{case_id}", description, "read_item_body", {"kind": kind, "body": body}, error)

    def both(case_id: str, description: str, kind: str, members: dict[str, Value], error: str | None = None) -> list[dict[str, Value]]:
        return [write(case_id, description, kind, members, error), read(case_id, description, kind, cbor(members), error)]

    whole = [
        ("request", "A request", "request", {"text": "Please bring the tent on Saturday."}),
        ("ask", "A question", "ask", {"text": "Are you free on Saturday?"}),
        ("answer-on-it", "An answer: on it", "answer", {"re": about, "did": "on_it"}),
        ("answer-seen", "An answer: seen", "answer", {"re": about, "did": "seen"}),
        ("answer-text", "An answer in words", "answer", {"re": about, "text": "Yes, after 10."}),
        ("withdraw", "A withdrawal", "withdraw", {"re": about}),
        ("one-character", "A text of one character", "ask", {"text": "?"}),
        ("line-feeds", "A text of three lines, with a line feed at each end", "request", {"text": "\nTent\nStove\n"}),
        ("joiner", "An emoji family held together by zero-width joiners", "request", {"text": "\U0001f468\u200d\U0001f469\u200d\U0001f467"}),
        ("right-to-left", "Right-to-left letters, with a right-to-left mark", "ask", {"text": "\u05de\u05d4 \u05e9\u05dc\u05d5\u05de\u05da?\u200f"}),
        ("hangul", "Hangul syllables", "ask", {"text": "\ud1a0\uc694\uc77c \uad1c\ucc2e\uc544?"}),
    ]
    edges = [
        ("no-text", "A text of no characters", ""),
        ("blank", "Spaces and line feeds alone", " \n\u00a0\u3000\n"),
        ("format-only", "A zero-width space alone", "\u200b"),
        ("not-nfc", "A text not in Normalization Form C", "Zoe\u0308"),
        ("not-nfc-hangul", "Hangul in jamo", "\u1112\u1161\u11ab"),
        *((f"u{point:04x}", f"A text with U+{point:04X}", f"a{chr(point)}b") for point in ITEM_EDGES),
    ]
    shapes = [
        ("re-15", "A re of 15 bytes", "withdraw", {"re": about[:15]}),
        ("re-17", "A re of 17 bytes", "withdraw", {"re": about + b"\x00"}),
        ("re-text", "A re that is text", "withdraw", {"re": "0123456789abcdef"}),
        ("text-bytes", "A text that is bytes", "request", {"text": b"Hello"}),
        ("answer-neither", "An answer with neither did nor text", "answer", {"re": about}),
        ("answer-both", "An answer with both did and text", "answer", {"re": about, "did": "seen", "text": "Yes"}),
        ("answer-did", "An answer whose did is another word", "answer", {"re": about, "did": "no"}),
        ("answer-windows", "An answer with windows, a member of a later version", "answer", {"re": about, "windows": []}),
        ("answer-no-re", "An answer with no re", "answer", {"did": "seen"}),
        ("withdraw-text", "A withdrawal with a text", "withdraw", {"re": about, "text": "Never mind"}),
        ("member-more", "A request with a member more", "request", {"text": "Hello", "urgent": True}),
        ("member-missing", "A request with no member", "request", {}),
    ]
    request, answer = {"text": "Hello"}, {"re": about, "did": "seen"}
    encoded = cbor(request)
    # The same map with `did` before `re`, whose key is shorter.
    unordered = b"\xa2" + cbor("did") + cbor("seen") + cbor("re") + cbor(about)
    if sorted(unordered) != sorted(cbor(answer)):
        raise SystemExit("the unordered map isn't the same members")
    return [
        *(made for one in whole for made in both(*one)),
        *(made for case_id, description, text in edges for made in both(case_id, description, "request", {"text": text}, bad)),
        *(made for one in shapes for made in both(*one, bad)),
        *(made for kind in ("hello", "ask_times", "hold") for made in both(f"kind-{kind.replace('_', '-')}", f"The kind {kind}", kind, {}, "unknown_item_kind")),
        write("request-59991", "A request whose text is 59991 bytes: a body of 60000", "request", {"text": "a" * 59991}),
        write("request-59992", "A request whose text is 59992 bytes", "request", {"text": "a" * 59992}, "too_large"),
        write("answer-59971", "An answer whose text is 59971 bytes: a body of 60000", "answer", {"re": about, "text": "a" * 59971}),
        write("answer-59972", "An answer whose text is 59972 bytes", "answer", {"re": about, "text": "a" * 59972}, "too_large"),
        write("order-kind", "An unknown kind is refused before a body too long", "hold", {"text": "a" * 59992}, "unknown_item_kind"),
        write("order-size", "A body too long is refused before its text is read", "request", {"text": "a" * 59991 + "\0"}, "too_large"),
        read("60001", "A body of 60001 bytes, else of its shape", "request", cbor({"text": "a" * 59992}), bad),
        read("order-kind", "An unknown kind is refused before a body that isn't CBOR", "hold", b"\xff", "unknown_item_kind"),
        read("map-order", "A map in another order", "answer", unordered, bad),
        read("long-length", "A length not in its shortest form", "request", encoded[:6] + b"\x78\x05" + b"Hello", bad),
        read("trailing", "A byte after the map", "request", encoded + b"\x00", bad),
        read("not-a-map", "Text alone, not a map", "request", cbor("Hello"), bad),
        read("empty", "A body of no bytes", "request", b"", bad),
        read("not-utf-8", "A text that isn't UTF-8", "request", encoded[:-1] + b"\xff", bad),
    ]


def build() -> dict[str, Value]:
    check_hkdf()
    check_aead()
    cases = [*link_cases(), *key_and_proof_cases(), *card_cases(), *safety_cases(), *photo_cases(), *item_cases()]
    return {"$schema": "../vectors.schema.json", "spec": SPEC, "version": VERSION, "cases": [*cases, *store_cases()]}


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
