#!/usr/bin/env python3
"""Writes the key release spec's test vectors (docs/specs/key-release/v1.md) from the spec's text, apart from the code that runs them.

    python crypto/vectorgen/key_release.py           write docs/specs/key-release/v1.vectors.json, then run `pnpm format`
    python crypto/vectorgen/key_release.py --check   exit 1 if the committed file's cases differ from what this writes

Expected outputs are never written by hand: each case states its inputs and, for a refusal, the code it means to reach, and this file's own
implementation of the spec computes the outputs and confirms the code. It uses only Python's standard library: HKDF, the HPKE key derivation for
X25519 and RFC 8032's Ed25519 are its own, checked against the crypto objects spec's derivation vectors before anything is written, and time zones
are `zoneinfo`'s, whose `fold=0` is the spec's rule 9. On Linux `zoneinfo` reads the system's time zone database, which CI runs with `-I`; where
there is none (Windows), it needs the `tzdata` package, so run it there without `-I`.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import re
import sys
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, available_timezones

SPEC = "key-release"
VERSION = "1.12"
ROOT = Path(__file__).resolve().parents[2]
VECTOR_FILE = ROOT / "docs" / "specs" / SPEC / "v1.vectors.json"
# The crypto objects vector file is written in parts: v1.vectors.json, then v1.part<n>.vectors.json.
CRYPTO_OBJECTS_VECTORS = ROOT / "docs" / "specs" / "crypto-objects" / "v1.vectors.json"

MAX_INT = 2**53 - 1
KEM_X25519 = 32
SKEW = 120_000
LATE = 21_600_000
WINDOW = 259_200_000
RELEASES_PER_OCCURRENCE = 4
MINUTE = 60_000
HOUR = 3_600_000
DAY = 86_400_000

Value = Any


class Refused(Exception):
    def __init__(self, code: str, why: str) -> None:
        super().__init__(f"{code}: {why}")
        self.code = code
        self.why = why


def require(condition: bool, code: str, why: str) -> None:
    if not condition:
        raise Refused(code, why)


# Canonical CBOR, the crypto objects spec's profile (its rules 1 to 9): the encoder alone, enough for tagged inputs.


def cbor_head(major: int, argument: int) -> bytes:
    if argument < 24:
        return bytes([major << 5 | argument])
    for info, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if argument < 256**size:
            return bytes([major << 5 | info]) + argument.to_bytes(size, "big")
    raise ValueError("argument too large")


def cbor(value: Value) -> bytes:
    if isinstance(value, bool):
        return b"\xf5" if value else b"\xf4"
    if isinstance(value, int):
        assert -MAX_INT <= value <= MAX_INT
        return cbor_head(0, value) if value >= 0 else cbor_head(1, -1 - value)
    if isinstance(value, bytes):
        return cbor_head(2, len(value)) + value
    if isinstance(value, str):
        data = value.encode("utf-8")
        return cbor_head(3, len(data)) + data
    if isinstance(value, list):
        return cbor_head(4, len(value)) + b"".join(cbor(item) for item in value)
    raise TypeError(f"not a value this file encodes: {value!r}")


def tagged(tag: str, *items: Value) -> bytes:
    return cbor([tag, *items])


def sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def key_id(alg: int | str, public: bytes) -> bytes:
    return sha256(tagged("sylo/v1/key-id", alg, public))


def hkdf_expand(prk: bytes, info: bytes, length: int) -> bytes:
    out, block, counter = b"", b"", 1
    while len(out) < length:
        block = hmac.new(prk, block + info + bytes([counter]), hashlib.sha256).digest()
        out += block
        counter += 1
    return out[:length]


def hkdf(ikm: bytes, info: bytes) -> bytes:
    """HKDF-SHA-256 with no salt, 32 bytes (the crypto objects spec's Terms)."""
    return hkdf_expand(hmac.new(bytes(32), ikm, hashlib.sha256).digest(), info, 32)


# X25519 (RFC 7748) and HPKE's DeriveKeyPair for DHKEM(X25519, HKDF-SHA256) (RFC 9180 section 7.1.3).

P = 2**255 - 19
A24 = 121665


def x25519(scalar: bytes, u_bytes: bytes) -> bytes:
    k = bytearray(scalar)
    k[0] &= 248
    k[31] &= 127
    k[31] |= 64
    n = int.from_bytes(k, "little")
    x1 = int.from_bytes(u_bytes, "little") & ((1 << 255) - 1)
    x2, z2, x3, z3, swap = 1, 0, x1, 1, 0
    for t in reversed(range(255)):
        bit = (n >> t) & 1
        swap ^= bit
        if swap:
            x2, x3, z2, z3 = x3, x2, z3, z2
        swap = bit
        a, b = (x2 + z2) % P, (x2 - z2) % P
        aa, bb = a * a % P, b * b % P
        e = (aa - bb) % P
        c, d = (x3 + z3) % P, (x3 - z3) % P
        da, cb = d * a % P, c * b % P
        x3, z3 = (da + cb) ** 2 % P, x1 * (da - cb) ** 2 % P
        x2, z2 = aa * bb % P, e * (aa + A24 * e) % P
    if swap:
        x2, z2 = x3, z3
    return (x2 * pow(z2, P - 2, P) % P).to_bytes(32, "little")


KEM_SUITE = b"KEM" + KEM_X25519.to_bytes(2, "big")


def derive_key_pair(ikm: bytes) -> tuple[bytes, bytes]:
    prk = hmac.new(b"", b"HPKE-v1" + KEM_SUITE + b"dkp_prk" + ikm, hashlib.sha256).digest()
    sk = hkdf_expand(prk, (32).to_bytes(2, "big") + b"HPKE-v1" + KEM_SUITE + b"sk", 32)
    return sk, x25519(sk, (9).to_bytes(32, "little"))


# Ed25519's public key from its 32-byte private key (RFC 8032 section 5.1.5).

L = 2**252 + 27742317777372353535851937790883648493
D = -121665 * pow(121666, P - 2, P) % P
SQRT_M1 = pow(2, (P - 1) // 4, P)


def _ed_add(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    x1, y1, z1, t1 = a
    x2, y2, z2, t2 = b
    aa, bb = (y1 - x1) * (y2 - x2) % P, (y1 + x1) * (y2 + x2) % P
    cc, dd = 2 * t1 * t2 * D % P, 2 * z1 * z2 % P
    e, f, g, h = bb - aa, dd - cc, dd + cc, bb + aa
    return e * f % P, g * h % P, f * g % P, e * h % P


def _ed_base() -> tuple[int, int, int, int]:
    y = 4 * pow(5, P - 2, P) % P
    x2 = (y * y - 1) * pow(D * y * y + 1, P - 2, P) % P
    x = pow(x2, (P + 3) // 8, P)
    if (x * x - x2) % P:
        x = x * SQRT_M1 % P
    if x & 1:
        x = P - x
    return x, y, 1, x * y % P


def ed25519_public(secret: bytes) -> bytes:
    digest = hashlib.sha512(secret).digest()
    scalar = int.from_bytes(digest[:32], "little")
    scalar &= (1 << 254) - 8
    scalar |= 1 << 254
    point, addend = (0, 1, 1, 0), _ed_base()
    while scalar:
        if scalar & 1:
            point = _ed_add(point, addend)
        addend = _ed_add(addend, addend)
        scalar >>= 1
    x, y, z, _ = point
    zi = pow(z, P - 2, P)
    x, y = x * zi % P, y * zi % P
    return (y | (x & 1) << 255).to_bytes(32, "little")


# The Worker's keys (rule 2).


def derive_keyrelease(inputs: dict[str, Value]) -> dict[str, Value]:
    secret = inputs["secret"]
    assert isinstance(secret, bytes) and len(secret) == 32
    sign = ed25519_public(hkdf(secret, tagged("sylo/v1/keyrelease-sign")))
    _, recipient = derive_key_pair(hkdf(secret, tagged("sylo/v1/keyrelease-recipient")))
    return {"sign": sign, "sign_kid": key_id("ed25519", sign), "recipient": recipient, "recipient_kid": key_id(KEM_X25519, recipient)}


def self_test() -> None:
    """This file's HKDF, X25519 DeriveKeyPair, Ed25519 and key ids against the crypto objects spec's own derivation vectors."""
    parts = [CRYPTO_OBJECTS_VECTORS, *sorted(CRYPTO_OBJECTS_VECTORS.parent.glob("v1.part*.vectors.json"))]
    accounts = recipients = 0
    for case in (case for part in parts for case in json.loads(part.read_text(encoding="utf-8"))["cases"]):
        inputs, expected = case["inputs"], case.get("expected")
        if case["operation"] == "derive_account":
            ark = bytes.fromhex(inputs["ark"]["hex"])
            assert ed25519_public(hkdf(ark, tagged("sylo/v1/identity-key"))).hex() == expected["identity"]["hex"], case["id"]
            assert hkdf(ark, tagged("sylo/v1/data-key")).hex() == expected["data_key"]["hex"], case["id"]
            accounts += 1
        elif case["operation"] == "derive_recipient" and inputs["kem"] == KEM_X25519 and expected is not None:
            _, pk = derive_key_pair(bytes.fromhex(inputs["secret"]["hex"]))
            assert pk.hex() == expected["pk"]["hex"], case["id"]
            assert key_id(KEM_X25519, pk).hex() == expected["kid"]["hex"], case["id"]
            recipients += 1
    assert accounts >= 2 and recipients >= 3, (accounts, recipients)


# Schedules (rules 8 to 12).

ZONE_TEXT = re.compile(r"[A-Za-z][A-Za-z0-9_+/-]{0,63}")
_ZONES: dict[str, str] = {}


def known_zone(name: str) -> str | None:
    """Rule 8: the database's own spelling of a zone's or a link's name, matched without regard to ASCII case; None for a name it lacks."""
    if not _ZONES:
        _ZONES.update((zone.lower(), zone) for zone in available_timezones())
        assert "europe/madrid" in _ZONES, "no time zone database: on Windows, run without -I so the tzdata package is found"
    return _ZONES.get(name.lower())


# In `dates`, the last day of whichever month it is; and the most days apart two occurrences of a schedule with `dates` are (rule 9).
LAST_DATE = -1
DATES_GAP = 62


def is_int(value: Value, low: int, high: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def increasing(values: list[int]) -> bool:
    return all(a < b for a, b in zip(values, values[1:], strict=False))


def check_schedule(value: Value) -> dict[str, Value]:
    """Rule 8: exactly `tz`, `at` and optionally `days` or `dates` (not both), each as its row says."""
    require(isinstance(value, dict), "invalid_schedule", "not a map")
    require(set(value) <= {"tz", "at", "days", "dates"}, "invalid_schedule", "a member this version doesn't define")
    tz = value.get("tz")
    require(isinstance(tz, str) and ZONE_TEXT.fullmatch(tz) is not None, "invalid_schedule", "tz breaks its form")
    require(known_zone(tz) is not None, "invalid_schedule", "a zone the database doesn't know")
    at = value.get("at")
    require(isinstance(at, list) and 1 <= len(at) <= 48, "invalid_schedule", "1 to 48 times")
    require(all(is_int(m, 0, 1439) for m in at) and increasing(at), "invalid_schedule", "times out of range or order")
    if "days" in value:
        days = value["days"]
        require(isinstance(days, list) and 1 <= len(days) <= 7, "invalid_schedule", "1 to 7 days")
        require(all(is_int(d, 1, 7) for d in days) and increasing(days), "invalid_schedule", "days out of range or order")
    if "dates" in value:
        require("days" not in value, "invalid_schedule", "days and dates together")
        dates = value["dates"]
        require(isinstance(dates, list) and 1 <= len(dates) <= 32, "invalid_schedule", "1 to 32 dates")
        days_of_month = dates[:-1] if is_int(dates[-1], LAST_DATE, LAST_DATE) else dates
        require(all(is_int(d, 1, 31) for d in days_of_month) and increasing(days_of_month), "invalid_schedule", "dates out of range or order")
    return value


def wall_instant(day: date, minutes: int, zone: ZoneInfo) -> int:
    """Rule 9: a wall-clock time in the zone as an instant; `fold=0` takes the earlier of two, and the offset before a gap."""
    local = datetime(day.year, day.month, day.day, minutes // 60, minutes % 60, tzinfo=zone, fold=0)
    return round(local.timestamp()) * 1000


def listed_day(schedule: dict[str, Value], day: date) -> bool:
    """Rule 9: whether a local date is one the schedule runs on: by its weekday, or by its day of the month (`-1` is the month's last)."""
    if "dates" in schedule:
        dates = schedule["dates"]
        return day.day in dates or (LAST_DATE in dates and (day + timedelta(days=1)).day == 1)
    return day.isoweekday() in schedule.get("days", [1, 2, 3, 4, 5, 6, 7])


def occurrence_list(schedule: dict[str, Value], start: int, count: int) -> list[int]:
    zone = ZoneInfo(known_zone(schedule["tz"]))
    first = datetime.fromtimestamp(start // 1000, tz=UTC).astimezone(zone).date() - timedelta(days=1)
    reach = DATES_GAP if "dates" in schedule else 7
    found = {
        wall_instant(first + timedelta(days=i), m, zone)
        for i in range(reach * count + 4)
        if listed_day(schedule, first + timedelta(days=i))
        for m in schedule["at"]
    }
    return sorted(t for t in found if t >= start)[:count]


def occurrences(inputs: dict[str, Value]) -> dict[str, Value]:
    schedule = check_schedule(inputs["schedule"])
    assert 1 <= inputs["count"] <= 32
    return {"times": occurrence_list(schedule, inputs["from"], inputs["count"])}


def due_check(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 12, refusing with the first code that applies."""
    schedule = check_schedule(inputs["schedule"])
    occurrence, now = inputs["occurrence"], inputs["now"]
    is_one = occurrence_list(schedule, occurrence, 1) == [occurrence]
    require(is_one and occurrence >= inputs["nbf"], "not_an_occurrence", "not a time the schedule names, or before nbf")
    require(now >= occurrence - SKEW, "not_due", "more than two minutes early")
    end = min(occurrence_list(schedule, occurrence + 1, 1)[0], occurrence + LATE)
    require(now < end and occurrence >= inputs["since"], "too_late", "past the end, or before the storage began")
    return {"due": occurrence, "until": end}


# The inactivity rule (rule 22) and the redemption's order (rule 30).


def inactivity(inputs: dict[str, Value]) -> dict[str, Value]:
    listed = set(inputs["listed"])
    seen = [stamp["seen"] for stamp in inputs["stamps"] if stamp["device"] in listed]
    require(any(time > inputs["now"] - WINDOW for time in seen), "inactive", "no listed device in use within 72 hours")
    return {"active": True}


DUE_CODES = ("ok", "invalid_schedule", "not_an_occurrence", "not_due", "too_late")


def redeem_check(inputs: dict[str, Value]) -> dict[str, Value]:
    kind = inputs["kind"]
    routine = kind == "routine"
    # Absent in every case of version 1.1, which carries no proof.
    proof = inputs.get("proof")
    assert kind in ("routine", "task", "web") and inputs["due"] in DUE_CODES
    require(inputs["activation"] == "ok", "activation_refused", "step 1")
    require(inputs["chain"] != "unavailable", "unavailable", "step 2: the backend")
    # From version 1.5 (rule 61): a chain that verified and whose last head is a home head, before every later step.
    require(inputs["chain"] != "home", "home_account", "step 2: a Sylo on a computer")
    require(inputs["chain"] == "ok", "chain_refused", "step 2")
    require(inputs["intent"] == "ok", "intent_refused", "step 3")
    if routine:
        require(inputs["occurrence"] is not None, "invalid_request", "step 4: no occurrence")
        require(inputs["due"] == "ok", inputs["due"], "step 4: the due check")
        require(proof is None, "invalid_request", "step 4: a proof with a routine")
        require(inputs["active"], "inactive", "step 5")
    elif kind == "task":
        require(inputs["occurrence"] is None, "invalid_request", "step 4: an occurrence for a task")
        require(proof is None, "invalid_request", "step 4: a proof with a task")
    else:
        require(inputs["occurrence"] is None and proof is not None, "invalid_request", "step 4: a web intent's occurrence, or no proof")
        require(proof == "ok", "companion_refused", "step 4: the companion proof (rule 54)")
    if not inputs["kept"]:
        if routine and inputs["known"]:
            require(inputs["made"] < RELEASES_PER_OCCURRENCE, "budget_exhausted", "step 6: four releases for the occurrence")
        else:
            require(inputs["served"] < inputs["releases"], "budget_exhausted", "step 6: the root's releases")
    require(inputs["deposit"] != "none", "no_deposit", "step 7")
    require(inputs["deposit"] != "unavailable", "unavailable", "step 7: the backend")
    require(inputs["deposit"] == "ok", "deposit_refused", "step 8")
    # From version 1.12 (rule 81): an epoch left out for being older than its scope's rotation epoch makes it `rotated_epoch`.
    require(inputs["left"] > 0, "rotated_epoch" if inputs.get("rotated", False) else "nothing_released", "step 9")
    return {"outcome": "retry" if inputs["kept"] and inputs["covered"] else "release"}


HOME_ACTIVATION = ("ok", "wrong_type", "wrong_audience")
HOME_CLOCK = ("ok", "skew", "none")


def home_release_check(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 62's order at the keeper, rule 66's kept receipt and rule 63's log, over each step's result."""
    kind = inputs["kind"]
    routine = kind == "routine"
    proof = inputs.get("proof")
    assert kind in ("routine", "task", "web") and inputs["due"] in DUE_CODES
    assert inputs["activation"] in HOME_ACTIVATION and inputs["clock"] in HOME_CLOCK and inputs["keys"] in ("ok", "key_mismatch")
    require(inputs["activation"] == "ok", "activation_refused", "step 1: not the runtime's activation")
    require(inputs["clock"] != "skew", "clock_skew", "step 2: more than five minutes off the edge's time")
    require(inputs["clock"] != "none", "unavailable", "step 2: no edge time from the last 10 minutes")
    require(inputs["chain"] != "not_home", "not_home", "step 3: no home, or another device's")
    require(inputs["chain"] == "ok", "chain_refused", "step 3")
    require(inputs["intent"] == "ok", "intent_refused", "step 4")
    if routine:
        require(inputs["occurrence"] is not None, "invalid_request", "step 5: no occurrence")
        require(inputs["due"] == "ok", inputs["due"], "step 5: the due check")
        require(proof is None, "invalid_request", "step 5: a proof with a routine")
        require(inputs["active"], "inactive", "step 6")
    elif kind == "task":
        require(inputs["occurrence"] is None, "invalid_request", "step 5: an occurrence for a task")
        require(proof is None, "invalid_request", "step 5: a proof with a task")
    else:
        require(inputs["occurrence"] is None and proof is not None, "invalid_request", "step 5: a web intent's occurrence, or no proof")
        require(proof == "ok", "companion_refused", "step 5: the channel proof (rule 60)")
    if not inputs["kept"]:
        if routine and inputs["known"]:
            require(inputs["made"] < RELEASES_PER_OCCURRENCE, "budget_exhausted", "step 7: four releases for the occurrence")
        else:
            require(inputs["served"] < inputs["releases"], "budget_exhausted", "step 7: the root's releases")
    require(inputs["keys"] == "ok", "release_refused", "step 8: a secret the chain doesn't list")
    require(inputs["left"] > 0, "nothing_released", "step 8: every epoch dropped")
    if inputs["kept"] and inputs["covered"]:
        return {"outcome": "retry"}
    require(inputs["logged"], "unavailable", "rule 63: the Unlock Log entry couldn't be appended")
    return {"outcome": "release"}


# The vector file.


class Cases:
    def __init__(self) -> None:
        self.cases: list[dict[str, Value]] = []
        self.ids: set[str] = set()

    def add(self, case_id: str, description: str, operation: str, inputs: dict[str, Value], error: str | None = None) -> None:
        assert case_id not in self.ids, case_id
        self.ids.add(case_id)
        case: dict[str, Value] = {"id": case_id, "description": description, "operation": operation, "inputs": vector(inputs)}
        try:
            outputs = OPERATIONS[operation](inputs)
        except Refused as refusal:
            assert error == refusal.code, f"{case_id}: refused {refusal}, expected {error}"
            case["error"] = error
        else:
            assert error is None, f"{case_id}: accepted, expected {error}"
            case["expected"] = vector(outputs)
        self.cases.append(case)


OPERATIONS: dict[str, Callable[[dict[str, Value]], dict[str, Value]]] = {
    "derive_keyrelease": derive_keyrelease,
    "check_schedule": lambda inputs: {"accepted": bool(check_schedule(inputs["schedule"]))},
    "occurrences": occurrences,
    "due_check": due_check,
    "inactivity": inactivity,
    "redeem_check": redeem_check,
    "home_release_check": home_release_check,
}


def vector(value: Value) -> Value:
    if isinstance(value, bytes):
        return {"hex": value.hex()}
    if isinstance(value, dict):
        return {key: vector(item) for key, item in value.items()}
    if isinstance(value, list):
        return [vector(item) for item in value]
    return value


def label(text: str, size: int = 32) -> bytes:
    """Fixed bytes named by a text: SHA-256 of it, cut to size."""
    return sha256(f"key-release {text}".encode())[:size]


def at(zone: str, year: int, month: int, day: int, hour: int, minute: int = 0, fold: int = 0) -> int:
    """A wall-clock time in a zone, as a time; used only to name inputs, never to compute an expected output."""
    return round(datetime(year, month, day, hour, minute, tzinfo=ZoneInfo(zone), fold=fold).timestamp()) * 1000


def utc(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return round(datetime(year, month, day, hour, minute, tzinfo=UTC).timestamp()) * 1000


WEEKDAYS = [1, 2, 3, 4, 5]
MORNING = {"tz": "Europe/Madrid", "at": [420], "days": WEEKDAYS}


def key_cases(cases: Cases) -> None:
    for name, secret, what in (
        ("keys-generation-one", label("master secret 1"), "A generation's signing and recipient keys, with their key ids, from its master secret"),
        ("keys-generation-two", label("master secret 2"), "Another master secret gives other keys"),
        ("keys-zero-secret", bytes(32), "A master secret of zeros still derives both keys"),
    ):
        cases.add(name, f"{what} (rule 2)", "derive_keyrelease", {"secret": secret})


def schedule_cases(cases: Cases) -> None:
    good = [
        ("schedule-weekdays", "Weekdays at 07:00 in a zone", MORNING),
        ("schedule-every-day", "No days: every day, twice", {"tz": "UTC", "at": [0, 720]}),
        ("schedule-most-times", "48 times a day, every half hour", {"tz": "Asia/Tokyo", "at": list(range(0, 1440, 30))}),
        ("schedule-last-minute", "23:59, the last minute of a day", {"tz": "America/New_York", "at": [1439]}),
        ("schedule-every-weekday", "All seven days named", {"tz": "Europe/Madrid", "at": [420], "days": [1, 2, 3, 4, 5, 6, 7]}),
        ("schedule-sunday", "Sunday alone, as 7", {"tz": "Australia/Lord_Howe", "at": [600], "days": [7]}),
        ("schedule-first-of-month", "The first of the month, alone", {"tz": "Europe/Madrid", "at": [540], "dates": [1]}),
        ("schedule-last-day-of-month", "The month's last day, alone, as -1", {"tz": "UTC", "at": [540], "dates": [-1]}),
        ("schedule-several-dates", "Several dates and the last day, with two times", {"tz": "America/New_York", "at": [480, 1200], "dates": [1, 15, -1]}),
        ("schedule-date-thirty-first", "The 31st, which some months lack", {"tz": "UTC", "at": [540], "dates": [31]}),
        ("schedule-every-date", "All 31 dates and the last day: the most it takes", {"tz": "UTC", "at": [540], "dates": [*range(1, 32), -1]}),
        ("schedule-zone-kept-under-older-name", "Asia/Kolkata, which some databases keep as Asia/Calcutta", {"tz": "Asia/Kolkata", "at": [420]}),
        ("schedule-zone-link", "Asia/Calcutta, a link's name", {"tz": "Asia/Calcutta", "at": [420]}),
        ("schedule-zone-renamed", "Europe/Kyiv, a zone's newer name", {"tz": "Europe/Kyiv", "at": [420]}),
        ("schedule-zone-three-parts", "A name in three parts", {"tz": "America/Argentina/Buenos_Aires", "at": [420]}),
        ("schedule-zone-etc-utc", "Etc/UTC, the zone UTC links to", {"tz": "Etc/UTC", "at": [420]}),
        ("schedule-zone-case", "A known zone in another case: names match without regard to case", {"tz": "europe/madrid", "at": [420]}),
    ]
    for case_id, what, schedule in good:
        cases.add(case_id, f"{what} (rule 8)", "check_schedule", {"schedule": schedule})
    bad = [
        ("schedule-too-many-times", "49 times", {"tz": "UTC", "at": [*range(0, 1440, 30), 1439]}),
        ("schedule-past-midnight", "1440 isn't a time of day", {"tz": "UTC", "at": [1440]}),
        ("schedule-negative-time", "A time below 0", {"tz": "UTC", "at": [-1]}),
        ("schedule-no-times", "An empty `at`", {"tz": "UTC", "at": []}),
        ("schedule-times-out-of-order", "Times not increasing", {"tz": "UTC", "at": [720, 420]}),
        ("schedule-time-repeated", "A time twice", {"tz": "UTC", "at": [420, 420]}),
        ("schedule-time-text", "A time as text", {"tz": "UTC", "at": ["07:00"]}),
        ("schedule-time-boolean", "A time as a boolean", {"tz": "UTC", "at": [True]}),
        ("schedule-at-not-array", "`at` as one integer", {"tz": "UTC", "at": 420}),
        ("schedule-day-zero", "Day 0", {"tz": "UTC", "at": [420], "days": [0]}),
        ("schedule-day-eight", "Day 8", {"tz": "UTC", "at": [420], "days": [8]}),
        ("schedule-days-empty", "An empty `days`", {"tz": "UTC", "at": [420], "days": []}),
        ("schedule-days-repeated", "A day twice", {"tz": "UTC", "at": [420], "days": [1, 1]}),
        ("schedule-days-out-of-order", "Days not increasing", {"tz": "UTC", "at": [420], "days": [5, 1]}),
        ("schedule-dates-empty", "An empty `dates`", {"tz": "UTC", "at": [420], "dates": []}),
        ("schedule-date-zero", "Date 0", {"tz": "UTC", "at": [420], "dates": [0]}),
        ("schedule-date-thirty-two", "Date 32", {"tz": "UTC", "at": [420], "dates": [32]}),
        ("schedule-date-minus-two", "-2, which isn't the last day", {"tz": "UTC", "at": [420], "dates": [-2]}),
        ("schedule-date-last-not-last", "-1 before another date", {"tz": "UTC", "at": [420], "dates": [-1, 1]}),
        ("schedule-date-last-alone-twice", "-1 twice", {"tz": "UTC", "at": [420], "dates": [1, -1, -1]}),
        ("schedule-dates-out-of-order", "Dates not increasing", {"tz": "UTC", "at": [420], "dates": [15, 1]}),
        ("schedule-dates-repeated", "A date twice", {"tz": "UTC", "at": [420], "dates": [1, 1]}),
        ("schedule-date-text", "A date as text", {"tz": "UTC", "at": [420], "dates": ["1"]}),
        ("schedule-date-boolean", "A date as a boolean", {"tz": "UTC", "at": [420], "dates": [True]}),
        ("schedule-dates-not-array", "`dates` as one integer", {"tz": "UTC", "at": [420], "dates": 1}),
        ("schedule-dates-too-many", "33 dates", {"tz": "UTC", "at": [420], "dates": [*range(1, 32), -1, -1]}),
        ("schedule-dates-with-days", "`dates` together with `days`", {"tz": "UTC", "at": [420], "days": [1], "dates": [1]}),
        ("schedule-no-zone", "No `tz`", {"at": [420]}),
        ("schedule-no-times-member", "No `at`", {"tz": "UTC"}),
        ("schedule-unknown-member", "A member this version doesn't define", {"tz": "UTC", "at": [420], "every": 2}),
        ("schedule-zone-unknown", "A zone no database knows", {"tz": "Mars/Olympus_Mons", "at": [420]}),
        ("schedule-zone-offset", "A UTC offset, which names no zone", {"tz": "+05", "at": [420]}),
        ("schedule-zone-too-long", "A zone name of 65 characters", {"tz": "A" * 65, "at": [420]}),
        ("schedule-zone-space", "A zone with a space after it", {"tz": "Europe/Madrid ", "at": [420]}),
        ("schedule-zone-empty", "An empty zone", {"tz": "", "at": [420]}),
        ("schedule-zone-bytes", "A zone as bytes", {"tz": b"Europe/Madrid", "at": [420]}),
        ("schedule-not-a-map", "An array, not a map", [420]),
    ]
    for case_id, what, schedule in bad:
        cases.add(case_id, f"{what} (rule 8)", "check_schedule", {"schedule": schedule}, "invalid_schedule")


def occurrence_cases(cases: Cases) -> None:
    madrid_daily_0230 = {"tz": "Europe/Madrid", "at": [150]}
    lord_howe_0215 = {"tz": "Australia/Lord_Howe", "at": [135]}
    lord_howe_0145 = {"tz": "Australia/Lord_Howe", "at": [105]}
    rows = [
        ("occurrences-weekdays", "Weekdays at 07:00 from a Friday at 06:00 skip the weekend", MORNING, at("Europe/Madrid", 2026, 10, 9, 6), 5),
        ("occurrences-from-an-occurrence", "An occurrence at `from` itself is the first", MORNING, at("Europe/Madrid", 2026, 10, 9, 7), 2),
        ("occurrences-just-after", "One millisecond after an occurrence, the next is the first", MORNING, at("Europe/Madrid", 2026, 10, 9, 7) + 1, 1),
        ("occurrences-summer-time-starts", "02:30 on the day the clock goes from 02:00 to 03:00 is 03:30 after the gap", madrid_daily_0230,
         utc(2026, 3, 28), 3),
        ("occurrences-summer-time-ends", "02:30 on the day the clock goes back to 02:00 is the earlier of the two", madrid_daily_0230,
         utc(2026, 10, 24), 3),
        ("occurrences-merged-in-gap", "02:30 and 03:30 name one instant on the day 02:00 jumps to 03:00", {"tz": "Europe/Madrid", "at": [150, 210]},
         at("Europe/Madrid", 2026, 3, 29, 0), 3),
        ("occurrences-reordered-in-gap", "02:30 moves past 03:10 on the day of the gap", {"tz": "Europe/Madrid", "at": [150, 190]},
         at("Europe/Madrid", 2026, 3, 29, 0), 3),
        ("occurrences-half-hour-gap", "A zone whose clock moves half an hour: 02:15 in its gap is 02:45", lord_howe_0215, utc(2026, 10, 2), 3),
        ("occurrences-half-hour-overlap", "A zone whose clock goes back half an hour: 01:45, which occurs twice, is the earlier",
         lord_howe_0145, utc(2027, 4, 2), 3),
        ("occurrences-weekly-across-summer-time", "Mondays at 09:00 in New York, across the end of summer time",
         {"tz": "America/New_York", "at": [540], "days": [1]}, utc(2026, 10, 20), 3),
        ("occurrences-no-summer-time", "Twice a day in a zone without summer time", {"tz": "Asia/Tokyo", "at": [420, 1140]}, utc(2026, 3, 28), 4),
        ("occurrences-zone-kept-under-older-name", "Daily at 07:00 in Asia/Kolkata, five and a half hours ahead of UTC",
         {"tz": "Asia/Kolkata", "at": [420]}, utc(2026, 10, 9), 2),
        ("occurrences-zone-in-another-case", "Daily at 07:00 in europe/madrid, as in Europe/Madrid", {"tz": "europe/madrid", "at": [420]},
         at("Europe/Madrid", 2026, 10, 9, 6), 2),
        ("occurrences-new-year", "Midnight in UTC, across a new year", {"tz": "UTC", "at": [0]}, utc(2026, 12, 31) + 1, 2),
        ("occurrences-first-of-month", "The first of every month at 09:00 in Lisbon, from the first of November", {"tz": "Europe/Lisbon", "at": [540], "dates": [1]},
         utc(2026, 11, 1, 12), 4),
        ("occurrences-last-day", "The last day of every month at 01:00, February's included", {"tz": "UTC", "at": [60], "dates": [-1]}, utc(2027, 1, 1), 4),
        ("occurrences-last-day-leap-february", "The last day of a leap year's February is the 29th", {"tz": "UTC", "at": [60], "dates": [-1]},
         utc(2028, 2, 1), 2),
        ("occurrences-several-dates", "The 1st, the 15th and the last day at 08:00 and 20:00, from the evening before the first",
         {"tz": "America/New_York", "at": [480, 1200], "dates": [1, 15, -1]}, utc(2026, 10, 31, 12), 5),
        ("occurrences-thirty-first", "The 31st skips the months without one", {"tz": "UTC", "at": [60], "dates": [31]}, utc(2027, 1, 1), 4),
        ("occurrences-thirtieth", "The 30th skips February", {"tz": "UTC", "at": [60], "dates": [30]}, utc(2027, 1, 1), 3),
        ("occurrences-twenty-ninth", "The 29th skips a February that isn't a leap year's",
         {"tz": "UTC", "at": [60], "dates": [29]}, utc(2026, 12, 30), 3),
        ("occurrences-twenty-ninth-leap", "The 29th takes a leap year's February", {"tz": "UTC", "at": [60], "dates": [29]}, utc(2027, 12, 30), 3),
        ("occurrences-thirty-first-and-last", "The 31st and the last day: the last day of April, and not the 31st of it",
         {"tz": "UTC", "at": [60], "dates": [31, -1]}, utc(2027, 3, 31), 4),
        ("occurrences-monthly-across-summer-time", "The last day of each month at 02:30 in Madrid, across the start and the end of summer time",
         {"tz": "Europe/Madrid", "at": [150], "dates": [-1]}, utc(2026, 2, 28), 9),
        ("occurrences-monthly-gap-day", "The 29th at 02:30 on the day the clock goes from 02:00 to 03:00 is 03:30",
         {"tz": "Europe/Madrid", "at": [150], "dates": [29]}, utc(2026, 3, 1), 2),
        ("occurrences-monthly-longest-gap", "The 31st alone, from the 31st of March at noon: the next is the 31st of May, 61 days on",
         {"tz": "UTC", "at": [0], "dates": [31]}, utc(2027, 3, 31, 12), 2),
        ("occurrences-thirty-two", "32 weekday mornings, across the end of summer time", MORNING, at("Europe/Madrid", 2026, 10, 1, 0), 32),
    ]
    for case_id, what, schedule, start, count in rows:
        cases.add(case_id, f"{what} (rule 9)", "occurrences", {"schedule": schedule, "from": start, "count": count})
    cases.add("occurrences-invalid-schedule", "A schedule rule 8 refuses has no occurrences (rule 9)", "occurrences",
              {"schedule": {"tz": "UTC", "at": [1440]}, "from": utc(2026, 1, 1), "count": 1}, "invalid_schedule")


def due_cases(cases: Cases) -> None:
    tuesday = at("Europe/Madrid", 2026, 10, 6, 7)
    nbf = at("Europe/Madrid", 2026, 10, 5, 8)
    since = utc(2026, 10, 1)
    hourly = {"tz": "Europe/Madrid", "at": list(range(0, 1440, 60))}
    madrid_0230 = {"tz": "Europe/Madrid", "at": [150]}

    def due(case_id: str, what: str, error: str | None = None, **changes: Value) -> None:
        inputs = {"schedule": MORNING, "nbf": nbf, "since": since, "occurrence": tuesday, "now": tuesday} | changes
        cases.add(case_id, f"{what} (rule 12)", "due_check", inputs, error)

    due("due-on-time", "Due at its time; its end is six hours on, before the next morning")
    due("due-two-minutes-early", "Due from two minutes before it", now=tuesday - 2 * MINUTE)
    due("due-too-early", "Not due a millisecond before that", "not_due", now=tuesday - 2 * MINUTE - 1)
    due("due-just-before-end", "Due until a millisecond before six hours late", now=tuesday + 6 * HOUR - 1)
    due("due-six-hours-late", "Too late at six hours", "too_late", now=tuesday + 6 * HOUR)
    due("due-next-occurrence-first", "On an hourly routine, due until the next occurrence", schedule=hourly, now=tuesday + HOUR - 1)
    due("due-at-next-occurrence", "Too late once the next occurrence begins", "too_late", schedule=hourly, now=tuesday + HOUR)
    due("due-off-schedule", "A minute after the time isn't an occurrence", "not_an_occurrence", occurrence=tuesday + MINUTE, now=tuesday + MINUTE)
    due("due-weekend", "Saturday at 07:00 isn't one of a weekday routine's", "not_an_occurrence",
        occurrence=at("Europe/Madrid", 2026, 10, 10, 7), now=at("Europe/Madrid", 2026, 10, 10, 7))
    due("due-before-nbf", "An occurrence before the root's nbf isn't the routine's", "not_an_occurrence",
        occurrence=at("Europe/Madrid", 2026, 10, 5, 7), now=at("Europe/Madrid", 2026, 10, 5, 7))
    due("due-at-nbf", "An occurrence at the root's nbf is the routine's first", nbf=tuesday)
    due("due-before-storage", "An occurrence before the object's storage began is too late", "too_late", since=tuesday + 1)
    due("due-at-storage-start", "An occurrence at the storage start is served", since=tuesday)
    due("due-gap-moved", "On the day of the gap, 02:30 is served at the instant after it", schedule=madrid_0230, nbf=utc(2026, 3, 1),
        since=utc(2026, 3, 1), occurrence=at("Europe/Madrid", 2026, 3, 29, 3, 30), now=at("Europe/Madrid", 2026, 3, 29, 3, 30))
    due("due-gap-unmoved", "On the day of the gap, 02:30 read with summer time's offset isn't an occurrence", "not_an_occurrence",
        schedule=madrid_0230, nbf=utc(2026, 3, 1), since=utc(2026, 3, 1), occurrence=utc(2026, 3, 29, 0, 30), now=utc(2026, 3, 29, 0, 30))
    due("due-overlap-later-instant", "The later 02:30 on the day the clock goes back isn't an occurrence", "not_an_occurrence",
        schedule=madrid_0230, nbf=since, since=since, occurrence=at("Europe/Madrid", 2026, 10, 25, 2, 30, fold=1),
        now=at("Europe/Madrid", 2026, 10, 25, 2, 30, fold=1))
    monthly = {"tz": "Europe/Madrid", "at": [540], "dates": [1, -1]}
    first = at("Europe/Madrid", 2026, 11, 1, 9)
    due("due-monthly", "A monthly routine's first of the month, served on time", schedule=monthly, nbf=since, occurrence=first, now=first)
    due("due-monthly-last-day", "Its last day of a month with 30 days, served", schedule=monthly, nbf=since,
        occurrence=at("Europe/Madrid", 2026, 11, 30, 9), now=at("Europe/Madrid", 2026, 11, 30, 9))
    due("due-monthly-too-late", "A monthly occurrence is too late at six hours, though the next is weeks off", "too_late", schedule=monthly,
        nbf=since, occurrence=first, now=first + 6 * HOUR)
    due("due-monthly-not-listed", "The second of the month isn't an occurrence of a routine on the first and the last", "not_an_occurrence",
        schedule=monthly, nbf=since, occurrence=at("Europe/Madrid", 2026, 11, 2, 9), now=at("Europe/Madrid", 2026, 11, 2, 9))
    due("due-monthly-short-month", "The last day of November isn't an occurrence of a routine on the 31st, which November lacks", "not_an_occurrence",
        schedule={"tz": "UTC", "at": [540], "dates": [31]}, nbf=since, occurrence=utc(2026, 11, 30, 9), now=utc(2026, 11, 30, 9))
    due("due-monthly-31st", "A routine on the 31st served on the 31st of October", schedule={"tz": "UTC", "at": [540], "dates": [31]}, nbf=since,
        occurrence=utc(2026, 10, 31, 9), now=utc(2026, 10, 31, 9))
    due("due-monthly-before-nbf", "A monthly occurrence before the root's nbf isn't the routine's", "not_an_occurrence", schedule=monthly,
        nbf=first + 1, occurrence=first, now=first)
    due("due-dates-with-days", "A schedule with both `days` and `dates`", "invalid_schedule",
        schedule={"tz": "UTC", "at": [420], "days": [1], "dates": [1]})
    due("due-invalid-schedule", "A schedule rule 8 refuses", "invalid_schedule", schedule={"tz": "UTC", "at": [420], "days": [0]})
    due("due-off-schedule-before-early", "Off the schedule and early: not an occurrence comes first", "not_an_occurrence",
        occurrence=tuesday + MINUTE, now=tuesday - HOUR)
    due("due-early-before-storage", "Early and before the storage start: not due comes first", "not_due", since=tuesday + 1, now=tuesday - HOUR)


def inactivity_cases(cases: Cases) -> None:
    now = utc(2026, 10, 9, 12)
    phone, laptop = label("phone", 16), label("laptop", 16)

    def inactive(case_id: str, what: str, stamps: list[tuple[bytes, int]], listed: list[bytes], error: str | None = None) -> None:
        inputs = {"stamps": [{"device": device, "seen": seen} for device, seen in stamps], "listed": listed, "now": now}
        cases.add(case_id, f"{what} (rule 22)", "inactivity", inputs, error)

    inactive("active-recent", "A listed device used an hour ago", [(phone, now - HOUR)], [phone])
    inactive("active-just-inside", "Used a millisecond inside 72 hours", [(phone, now - WINDOW + 1)], [phone])
    inactive("inactive-at-72-hours", "Used exactly 72 hours ago is too long", [(phone, now - WINDOW)], [phone], "inactive")
    inactive("inactive-no-stamp", "No stamp at all", [], [phone], "inactive")
    inactive("inactive-removed-device", "Only a device the last head no longer lists was used", [(laptop, now - HOUR), (phone, now - 4 * DAY)],
             [phone], "inactive")
    inactive("active-one-of-two", "One of two listed devices used recently", [(phone, now - 4 * DAY), (laptop, now - HOUR)], [phone, laptop])


def redeem_cases(cases: Cases) -> None:
    base = {
        "kind": "routine", "activation": "ok", "chain": "ok", "intent": "ok", "occurrence": utc(2026, 10, 6, 5), "due": "ok", "active": True,
        "kept": False, "known": False, "served": 0, "releases": 10, "made": 0, "deposit": "ok", "left": 2, "covered": False,
    }
    task = base | {"kind": "task", "occurrence": None, "releases": 3}

    def redeem(case_id: str, what: str, error: str | None = None, start: dict[str, Value] = base, **changes: Value) -> None:
        cases.add(case_id, f"{what} (rule 30)", "redeem_check", start | changes, error)

    redeem("redeem-release", "Every step passes: a release")
    redeem("redeem-activation-refused", "Not an activation key object", "activation_refused", activation="invalid_object")
    redeem("redeem-activation-before-chain", "The activation key is checked before the chain is fetched", "activation_refused",
           activation="wrong_type", chain="unavailable")
    redeem("redeem-chain-unavailable", "The backend can't serve the chain", "unavailable", chain="unavailable")
    redeem("redeem-chain-refused", "The chain the backend serves is behind the object's pin", "chain_refused", chain="stale_bundle")
    redeem("redeem-chain-before-intent", "The chain comes before the intent", "chain_refused", chain="bundle_fork", intent="expired")
    redeem("redeem-intent-refused", "A device cancelled the routine", "intent_refused", intent="cancelled")
    redeem("redeem-intent-before-occurrence", "The intent comes before the occurrence", "intent_refused", intent="expired", occurrence=None)
    redeem("redeem-no-occurrence", "A routine without an occurrence", "invalid_request", occurrence=None)
    redeem("redeem-not-due", "The due check: early", "not_due", due="not_due")
    redeem("redeem-too-late", "The due check: late", "too_late", due="too_late")
    redeem("redeem-not-an-occurrence", "The due check: off the schedule", "not_an_occurrence", due="not_an_occurrence")
    redeem("redeem-invalid-schedule", "The due check: a schedule rule 8 refuses", "invalid_schedule", due="invalid_schedule")
    redeem("redeem-due-before-inactive", "The due check comes before the inactivity rule", "too_late", due="too_late", active=False)
    redeem("redeem-inactive", "No device around for 72 hours", "inactive", active=False)
    redeem("redeem-inactive-before-budget", "The inactivity rule comes before the budget", "inactive", active=False, served=10)
    redeem("redeem-budget-spent", "A new occurrence when the root's releases are spent", "budget_exhausted", served=10)
    redeem("redeem-budget-last", "The last occurrence the root's releases allow", served=9)
    redeem("redeem-served-occurrence-again", "An occurrence served before doesn't count again, even with the releases spent", known=True,
           served=10, made=1)
    redeem("redeem-occurrence-fourth", "A fourth release for one occurrence", known=True, made=3)
    redeem("redeem-occurrence-fifth", "A fifth release for one occurrence", "budget_exhausted", known=True, made=4)
    redeem("redeem-budget-before-deposit", "The budget comes before the deposit", "budget_exhausted", served=10, deposit="none")
    redeem("redeem-no-deposit", "The backend holds no deposit for the intent", "no_deposit", deposit="none")
    redeem("redeem-deposit-unavailable", "The backend can't serve the deposit", "unavailable", deposit="unavailable")
    redeem("redeem-deposit-refused", "The deposit is sealed to no recipient the Worker holds", "deposit_refused", deposit="wrong_recipient")
    redeem("redeem-deposit-before-nothing", "The deposit comes before what it gives", "no_deposit", deposit="none", left=0)
    redeem("redeem-nothing-released", "Every epoch the deposit holds has been dropped", "nothing_released", left=0)
    redeem("redeem-rotated-epoch", "Every epoch left out, at least one for being older than its scope's rotation epoch (rule 81)", "rotated_epoch",
           left=0, rotated=True)
    redeem("redeem-rotated-one-left", "An older epoch left out for a rotation, and one epoch still given: a release (rule 81)", left=1, rotated=True)
    redeem("redeem-rotated-false-dropped", "Every epoch dropped and none left out for a rotation, said outright (rule 81)", "nothing_released",
           left=0, rotated=False)
    redeem("redeem-retry", "A retry from the kept receipt's activation, covering its epochs", kept=True, known=True, made=1, covered=True)
    redeem("redeem-retry-skips-budget", "A retry is answered whatever the budgets say", kept=True, known=True, made=4, served=10, covered=True)
    redeem("redeem-retry-after-drop", "A retry after an epoch was dropped releases afresh", kept=True, known=True, made=1, covered=False)
    redeem("redeem-retry-checks-due", "A retry still passes the due check", "too_late", kept=True, covered=True, due="too_late")
    redeem("redeem-retry-checks-deposit", "A retry still redeems the deposit", "deposit_refused", kept=True, covered=True,
           deposit="key_mismatch")
    redeem("redeem-task", "A task's release, with no occurrence", start=task)
    redeem("redeem-task-occurrence", "A task with an occurrence", "invalid_request", start=task, occurrence=utc(2026, 10, 6, 5))
    redeem("redeem-task-budget", "A task's releases spent", "budget_exhausted", start=task, served=3)
    redeem("redeem-task-ignores-inactivity", "The inactivity rule never applies to a task", start=task, active=False)
    redeem("redeem-task-ignores-due", "A task has no due check", start=task, due="not_due")
    redeem("redeem-task-retry", "A task's retry from the same activation", start=task, kept=True, covered=True, served=3)

    # Version 1.2: a browser's grant, released only with its companion proof (rules 53 and 54).
    web = base | {"kind": "web", "occurrence": None, "releases": 100000, "proof": "ok"}

    def grant(case_id: str, what: str, error: str | None = None, **changes: Value) -> None:
        cases.add(case_id, f"{what} (rules 30 and 53)", "redeem_check", web | changes, error)

    grant("redeem-web", "A web intent's release, with its proof and no occurrence")
    grant("redeem-web-retry", "A web intent's retry from the same activation, served from the kept receipt", kept=True, covered=True, served=1)
    grant("redeem-web-new-activation", "A new activation's release under a web intent served before", served=1)
    grant("redeem-web-no-proof", "A web intent without a proof", "invalid_request", proof=None)
    grant("redeem-web-occurrence", "A web intent with an occurrence", "invalid_request", occurrence=utc(2026, 10, 6, 5))
    redeem("redeem-routine-proof", "A proof with a routine intent (rule 30)", "invalid_request", proof="ok")
    redeem("redeem-task-proof", "A proof with a task intent (rule 30)", "invalid_request", start=task, proof="ok")
    for code in ("malformed", "wrong_account", "wrong_intent", "unknown_key", "bad_signature", "wrong_audience"):
        grant(f"redeem-web-proof-{code.replace('_', '-')}", f"The proof refused: {code}", "companion_refused", proof=code)
    grant("redeem-web-intent-before-proof", "The intent comes before the proof", "intent_refused", intent="cancelled", proof="bad_signature")
    grant("redeem-web-proof-before-budget", "The proof comes before the budget", "companion_refused", proof="wrong_audience", served=100000)
    grant("redeem-web-proof-before-deposit", "The proof comes before the deposit", "companion_refused", proof="bad_signature", deposit="none")
    grant("redeem-web-ignores-inactivity", "The inactivity rule never applies to a web intent", active=False)
    grant("redeem-web-ignores-due", "A web intent has no due check", due="not_due")
    grant("redeem-web-budget", "A web intent's releases spent", "budget_exhausted", served=100000)
    grant("redeem-web-retry-skips-budget", "A retry from the same activation is answered whatever the budget says", kept=True, covered=True,
          served=100000)
    grant("redeem-web-no-deposit", "The backend holds no deposit for the grant", "no_deposit", deposit="none")


def home_cases(cases: Cases) -> None:
    """Version 1.5's cases (rules 60 to 68): the Worker refusing a home account, then the keeper's order, after every case of 1.2."""
    base = {
        "kind": "routine", "activation": "ok", "chain": "ok", "intent": "ok", "occurrence": utc(2026, 10, 6, 5), "due": "ok", "active": True,
        "kept": False, "known": False, "served": 0, "releases": 10, "made": 0, "deposit": "ok", "left": 2, "covered": False,
    }

    def redeem(case_id: str, what: str, error: str | None = None, **changes: Value) -> None:
        cases.add(case_id, f"{what} (rules 30 and 61)", "redeem_check", base | changes, error)

    redeem("redeem-home-account", "The account's Sylo lives on a computer: the Worker releases nothing", "home_account", chain="home")
    redeem("redeem-home-before-intent", "A home account, before the intent's codes", "home_account", chain="home", intent="cancelled")
    redeem("redeem-home-with-deposit", "A deposit left behind opens nothing", "home_account", chain="home", deposit="ok")
    redeem("redeem-home-after-activation", "The activation key is checked first", "activation_refused", chain="home", activation="wrong_type")
    redeem("redeem-home-after-unavailable", "A chain the backend can't serve tells nothing of a home", "unavailable", chain="unavailable")
    web = {"kind": "web", "occurrence": None, "releases": 100000, "proof": "ok"}
    redeem("redeem-home-web", "A browser's grant for a home account", "home_account", chain="home", **web)

    keeper = {k: v for k, v in base.items() if k != "deposit"} | {"clock": "ok", "keys": "ok", "logged": True}
    task = keeper | {"kind": "task", "occurrence": None, "releases": 3}
    grant = keeper | {"kind": "web", "occurrence": None, "releases": 100000, "proof": "ok"}

    def check(case_id: str, what: str, error: str | None = None, start: dict[str, Value] = keeper, **changes: Value) -> None:
        cases.add(case_id, f"{what} (rule 62)", "home_release_check", start | changes, error)

    check("home-release", "Every step passes, the entry logged: a release")
    check("home-release-activation-type", "Not an activation key object", "activation_refused", activation="wrong_type")
    check("home-release-activation-other", "Not the activation of the runtime the keeper started", "activation_refused", activation="wrong_audience")
    check("home-release-activation-before-clock", "The activation before the clock", "activation_refused", activation="wrong_audience", clock="skew")
    check("home-release-skew", "The keeper's clock more than five minutes off the edge's", "clock_skew", clock="skew")
    check("home-release-no-edge-time", "No edge time in the last 10 minutes", "unavailable", clock="none")
    check("home-release-clock-before-chain", "The clock before the chain", "clock_skew", clock="skew", chain="not_home")
    check("home-release-not-home", "The chain's last head names no home, or another device", "not_home", chain="not_home")
    check("home-release-chain-refused", "The chain behind the keeper's pin", "chain_refused", chain="stale_bundle")
    check("home-release-chain-before-intent", "The chain before the intent", "not_home", chain="not_home", intent="cancelled")
    check("home-release-intent", "A device cancelled the routine", "intent_refused", intent="cancelled")
    check("home-release-intent-before-occurrence", "The intent before the occurrence", "intent_refused", intent="expired", occurrence=None)
    check("home-release-no-occurrence", "A routine without an occurrence", "invalid_request", occurrence=None)
    check("home-release-not-due", "The due check: early", "not_due", due="not_due")
    check("home-release-too-late", "The due check: late", "too_late", due="too_late")
    check("home-release-due-before-inactive", "The due check before the inactivity rule", "not_due", due="not_due", active=False)
    check("home-release-inactive", "No device around for 72 hours: the computer's routines pause (rule 64)", "inactive", active=False)
    check("home-release-inactive-before-budget", "The inactivity rule before the budget", "inactive", active=False, served=10)
    check("home-release-budget", "The root's releases spent", "budget_exhausted", served=10)
    check("home-release-fifth", "A fifth release for one occurrence", "budget_exhausted", known=True, made=4)
    check("home-release-budget-before-keys", "The budget before the keys", "budget_exhausted", served=10, keys="key_mismatch")
    check("home-release-key-mismatch", "A secret the ARK gives that the chain doesn't list: the ARK isn't this account's", "release_refused", keys="key_mismatch")
    check("home-release-keys-before-nothing", "The keys' check before what's left", "release_refused", keys="key_mismatch", left=0)
    check("home-release-nothing", "Every epoch dropped", "nothing_released", left=0)
    check("home-release-nothing-before-log", "Nothing to release, so nothing to log", "nothing_released", left=0, logged=False)
    check("home-release-not-logged", "The Unlock Log entry couldn't be appended: nothing opens before it's logged (rule 63)", "unavailable", logged=False)
    check("home-release-retry", "A retry served from the kept receipt, with no new entry (rule 66)", kept=True, known=True, made=1, covered=True, logged=False)
    check("home-release-retry-skips-budget", "A retry is answered whatever the budgets say", kept=True, known=True, made=4, served=10, covered=True)
    check("home-release-retry-after-drop", "A retry after an epoch was dropped releases afresh, and logs", "unavailable", kept=True, known=True, made=1,
          covered=False, logged=False)
    check("home-release-retry-checks-clock", "A retry still checks the clock", "clock_skew", kept=True, covered=True, clock="skew")
    check("home-release-task", "A task's release", start=task)
    check("home-release-task-occurrence", "A task with an occurrence", "invalid_request", start=task, occurrence=utc(2026, 10, 6, 5))
    check("home-release-task-ignores-inactivity", "The inactivity rule never applies to a task", start=task, active=False)
    check("home-release-web", "A browser's grant, with its channel's proof (rule 60)", start=grant)
    check("home-release-web-proof", "The channel proof refused", "companion_refused", start=grant, proof="wrong_challenge")
    check("home-release-web-no-proof", "A web intent without its proof", "invalid_request", start=grant, proof=None)
    check("home-release-web-ignores-inactivity", "Web intents keep rule 53: the channel proof is the presence (rule 64)", start=grant, active=False)


def build() -> dict[str, Value]:
    self_test()
    cases = Cases()
    key_cases(cases)
    schedule_cases(cases)
    occurrence_cases(cases)
    due_cases(cases)
    inactivity_cases(cases)
    redeem_cases(cases)
    home_cases(cases)
    return {"$schema": "../vectors.schema.json", "spec": SPEC, "version": VERSION, "cases": cases.cases}


def same(left: Value, right: Value) -> bool:
    """Equality of decoded values that tells booleans from integers, unlike Python's ==."""
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(same(left[key], right[key]) for key in left)
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(same(a, b) for a, b in zip(left, right, strict=True))
    return type(left) is type(right) and left == right


def render(document: dict[str, Value]) -> str:
    """One line per member of each case, as the other vector files have it; Biome then wraps what runs past 160 columns."""
    lines = ["{", f'  "$schema": {json.dumps(document["$schema"])},', f'  "spec": {json.dumps(SPEC)},', f'  "version": {json.dumps(VERSION)},']
    lines.append('  "cases": [')
    for index, case in enumerate(document["cases"]):
        members_text = ",\n".join(f"      {json.dumps(key)}: {json.dumps(item, ensure_ascii=True)}" for key, item in case.items())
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
        if not same(committed, document):
            print(f"{VECTOR_FILE.name} differs from what {Path(__file__).name} writes; run it, then pnpm format", file=sys.stderr)
            return 1
        print(f"{VECTOR_FILE.name}: {len(document['cases'])} cases, as written")
        return 0
    VECTOR_FILE.write_text(render(document), encoding="utf-8", newline="\n")
    print(f"wrote {len(document['cases'])} cases to {VECTOR_FILE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
