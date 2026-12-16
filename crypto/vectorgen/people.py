#!/usr/bin/env python3
"""Writes the people spec's test vectors (docs/specs/people/v1.md) from the spec's text, apart from the code that runs them.

    python crypto/vectorgen/people.py           write docs/specs/people/v1.vectors.json, then run `pnpm format`
    python crypto/vectorgen/people.py --check   exit 1 if the committed file's cases differ from what this writes

Expected outputs are never written by hand: each case states its inputs and, for a refusal, the code it means to reach, and this file's own
implementation of the spec computes the outputs and confirms the code. It uses only Python's standard library: HKDF is its own, checked against
RFC 5869's test case 3 (no salt) before anything is written. CI runs `--check`, packages/vectors/src/people.test.ts checks every case of the
invite operations again with Node's own HKDF and HMAC, and apps/edge/src/peer-store.test.ts runs every `peer_store` case against the code a
person's Sylo runs, with the crypto core reading each envelope's header.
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
VERSION = "1.4"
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
SENDER_HELD = 100
ALL_DAY = 300
ALL_HELD = 500
MAX_LIFE = 604_800_000
AT_AHEAD = 300_000
SLACK = 120_000
MAX_STORED = 1000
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
        return {"known": False, "calls": [], "items": 0, "charged": 0, "held": 0, "held_charged": 0, "kept": 0, "stored": 0}
    today = row["day"] == now // DAY_MS
    return {
        "known": True,
        "calls": [at for at in row["calls"] if at > now - HOUR_MS],
        "items": row["items"] if today else 0,
        "charged": row["charged"] if today else 0,
        "held": row["held"],
        "held_charged": row["held_charged"],
        "kept": row["kept"],
        "stored": row["stored"],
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
    others_stored = totals["stored"] - counts["stored"]
    if others_stored + counts["kept"] >= MAX_STORED:
        return answered("busy")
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
            "stored": totals["stored"] - row["stored"],
        },
        "senders": [{**each, "charged": 0, "held_charged": 0, "stored": 0} if each is row else each for each in state["senders"]],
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


def totals_of(items: int = 0, held: int = 0, stored: int | None = None, day: int = NOW // DAY_MS) -> dict[str, Value]:
    """The receiver's shared totals: the day's items, the items held, and the envelopes stored, which are the held ones unless said."""
    return {"day": day, "items": items, "held": held, "stored": held if stored is None else stored}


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
        "The 101st item of one sender held at once",
        state_of(senders=[stored_of(held=100)], totals=totals_of(held=100)),
        plain,
        "busy",
    )
    add("store-301st-item", "The 301st item of everyone in a UTC day", state_of(totals=totals_of(items=300)), plain, "busy")
    add("store-501st-held", "The 501st item held at once", state_of(totals=totals_of(held=500)), plain, "busy")

    # Rule 41's hard bounds, answered before anything is counted.
    add(
        "store-1000th-envelope",
        "With 999 envelopes stored, held to no limit, one more is taken",
        state_of(totals=totals_of(stored=999)),
        plain,
        "held",
    )
    add(
        "store-1001st-envelope",
        "With 1000 envelopes stored, every sender is answered busy (rule 41)",
        state_of(totals=totals_of(stored=1000)),
        plain,
        "busy",
    )
    add(
        "store-1001st-envelope-repeat",
        "And a repeated id too: the bound comes before the seen list",
        state_of(totals=totals_of(stored=1000), seen=seen),
        plain,
        "busy",
        hide=False,
    )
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
        "shadow-held-freed",
        "A blocked sender's 100 held, then an opening pass that could have opened them: none counts as held, and its next item is held",
        blocked(senders=[counts_of(items=0, held=0)]),
        "held",
    )
    shadow(
        "shadow-held-kept",
        "With no pin its 100 count as held until each id's exp: busy, as an unblocked sender with no pin",
        blocked(senders=[counts_of(held=100, kept=100)]),
        "busy",
    )
    shadow(
        "shadow-held-total",
        "A blocked sender's held count is read with what the others hold, by its own sender",
        blocked(senders=[counts_of(held=1, kept=1)], totals=totals_of(held=499)),
        "busy",
    )
    shadow(
        "shadow-stored-own",
        "And its envelopes that would be stored, with those the others have stored: busy at 1000",
        blocked(senders=[counts_of(kept=10)], totals=totals_of(stored=990)),
        "busy",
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
