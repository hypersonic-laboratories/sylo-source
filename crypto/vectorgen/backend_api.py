#!/usr/bin/env python3
"""Writes the backend API spec's test vectors (docs/specs/backend-api/v1.md) from the spec's text, apart from the code that runs them.

    python crypto/vectorgen/backend_api.py           write docs/specs/backend-api/v1.vectors.json, then run `pnpm format`
    python crypto/vectorgen/backend_api.py --check   exit 1 if the committed file's cases differ from what this writes

Expected outputs are never written by hand: each case states its inputs and, for a refusal, the code it means to reach, and this file's own
implementation of the spec computes the outputs and confirms the code (and, where a case names one, the reason). It uses only Python's standard
library; Ed25519 is RFC 8032's own algorithm with the crypto objects spec's rule 14 checks, and ES256 is ECDSA over P-256 with that spec's rule 15
checks, each tested against its RFC's vectors (8032, and 6979's for P-256) before anything is written.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

SPEC = "backend-api"
VERSION = "1.77"
VECTOR_FILE = Path(__file__).resolve().parents[2] / "docs" / "specs" / SPEC / "v1.vectors.json"

MAX_INT = 2**53 - 1
MAX_U32 = 2**32 - 1
WINDOW = 60000
SKEW = 120000
MAX_DEPTH = 16
KEM_X25519 = 32
KEM_XWING = 25722

Value = Any


class Null:
    """A member the body holds as JSON `null`, which a check cannot return as None (None means the member breaks its rules)."""


NULL = Null()


class Refused(Exception):
    def __init__(self, code: str, why: str) -> None:
        super().__init__(f"{code}: {why}")
        self.code = code
        self.why = why


def require(condition: bool, code: str, why: str) -> None:
    if not condition:
        raise Refused(code, why)


def full(pattern: str) -> Callable[[str], bool]:
    compiled = re.compile(pattern)
    return lambda text: compiled.fullmatch(text) is not None


# Base64url (docs/specs/base64url/v1.md): no padding, one text per byte string.

is_b64u_text = full(r"[A-Za-z0-9_-]*")
B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def from_b64u(text: str) -> bytes | None:
    if not is_b64u_text(text) or len(text) % 4 == 1:
        return None
    data = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    return data if b64u(data) == text else None


# Canonical CBOR, the crypto objects spec's profile (rules 1 to 9 there): the encoder alone, enough for contexts and tagged inputs.


def cbor_head(major: int, argument: int) -> bytes:
    if argument < 24:
        return bytes([major << 5 | argument])
    for info, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if argument < 1 << (8 * size):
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
    if isinstance(value, dict):
        entries = sorted((cbor(key), cbor(item)) for key, item in value.items())
        return cbor_head(5, len(entries)) + b"".join(key + item for key, item in entries)
    raise TypeError(f"not a value of the profile: {value!r}")


def sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


# Ed25519, RFC 8032 section 6, verified as the crypto objects spec's rule 14 says: canonical A and R of no small order, S < L, cofactorless.

P = 2**255 - 19
L = 2**252 + 27742317777372353535851937790883648493
D = -121665 * pow(121666, P - 2, P) % P
SQRT_M1 = pow(2, (P - 1) // 4, P)
IDENTITY = (0, 1, 1, 0)


def _add(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    pa, pb = (a[1] - a[0]) * (b[1] - b[0]) % P, (a[1] + a[0]) * (b[1] + b[0]) % P
    pc, pd = 2 * a[3] * b[3] * D % P, 2 * a[2] * b[2] % P
    e, f, g, h = pb - pa, pd - pc, pd + pc, pb + pa
    return (e * f % P, g * h % P, f * g % P, e * h % P)


def _mul(scalar: int, point: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    result = IDENTITY
    while scalar > 0:
        if scalar & 1:
            result = _add(result, point)
        point = _add(point, point)
        scalar >>= 1
    return result


def _equal(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> bool:
    return (a[0] * b[2] - b[0] * a[2]) % P == 0 and (a[1] * b[2] - b[1] * a[2]) % P == 0


def _recover_x(y: int, sign: int) -> int | None:
    if y >= P:
        return None
    x2 = (y * y - 1) * pow(D * y * y + 1, P - 2, P)
    if x2 % P == 0:
        return None if sign else 0
    x = pow(x2, (P + 3) // 8, P)
    if (x * x - x2) % P != 0:
        x = x * SQRT_M1 % P
    if (x * x - x2) % P != 0:
        return None
    return P - x if (x & 1) != sign else x


_GY = 4 * pow(5, P - 2, P) % P
_GX = _recover_x(_GY, 0)
assert _GX is not None
G = (_GX, _GY, 1, _GX * _GY % P)


def _compress(point: tuple[int, int, int, int]) -> bytes:
    z = pow(point[2], P - 2, P)
    x, y = point[0] * z % P, point[1] * z % P
    return (y | ((x & 1) << 255)).to_bytes(32, "little")


def _decompress(data: bytes) -> tuple[int, int, int, int] | None:
    """A point of no small order whose encoding is canonical, or None."""
    y = int.from_bytes(data, "little")
    sign, y = y >> 255, y & ((1 << 255) - 1)
    x = _recover_x(y, sign)
    if x is None:
        return None
    point = (x, y, 1, x * y % P)
    return None if _compress(point) != data or _equal(_mul(8, point), IDENTITY) else point


def _expand(secret: bytes) -> tuple[int, bytes]:
    digest = hashlib.sha512(secret).digest()
    return (int.from_bytes(digest[:32], "little") & ((1 << 254) - 8)) | (1 << 254), digest[32:]


def ed25519_public(secret: bytes) -> bytes:
    return _compress(_mul(_expand(secret)[0], G))


def ed25519_sign(secret: bytes, message: bytes) -> bytes:
    scalar, prefix = _expand(secret)
    public = _compress(_mul(scalar, G))
    r = int.from_bytes(hashlib.sha512(prefix + message).digest(), "little") % L
    big_r = _compress(_mul(r, G))
    k = int.from_bytes(hashlib.sha512(big_r + public + message).digest(), "little") % L
    return big_r + ((r + k * scalar) % L).to_bytes(32, "little")


def ed25519_verify(public: bytes, message: bytes, signature: bytes) -> bool:
    point_a, point_r = _decompress(public), _decompress(signature[:32])
    s = int.from_bytes(signature[32:], "little")
    if point_a is None or point_r is None or s >= L:
        return False
    k = int.from_bytes(hashlib.sha512(signature[:32] + public + message).digest(), "little") % L
    return _equal(_mul(s, G), _add(point_r, _mul(k, point_a)))


def _point(data: bytes) -> tuple[int, int, int, int]:
    """A point from its encoding with no check of its order, for building the cases that rule 14 refuses."""
    y = int.from_bytes(data, "little")
    sign, y = y >> 255, y & ((1 << 255) - 1)
    x = _recover_x(y, sign)
    assert x is not None
    return (x, y, 1, x * y % P)


def _order(point: tuple[int, int, int, int]) -> int:
    """The order of a point of small order: 1, 2, 4 or 8."""
    return next(n for n in (1, 2, 4, 8) if _equal(_mul(n, point), IDENTITY))


def _small_order_points() -> dict[int, bytes]:
    """An encoding of a point of each small order, the order-8 one found as [L] times a point outside the prime-order group."""
    points = {1: (1).to_bytes(32, "little"), 2: (P - 1).to_bytes(32, "little"), 4: bytes(32)}
    y = 2
    while 8 not in points:
        x = _recover_x(y, 0)
        if x is not None:
            torsion = _mul(L, (x, y, 1, x * y % P))
            if _order(torsion) == 8:
                points[8] = _compress(torsion)
        y += 1
    for order, data in points.items():
        assert _order(_point(data)) == order and _decompress(data) is None
    return points


def _lenient(data: bytes) -> tuple[int, int, int, int]:
    """A point decoded the way a lenient library does: y taken mod p, and a sign bit on x = 0 ignored."""
    y = int.from_bytes(data, "little")
    sign, y = y >> 255, (y & ((1 << 255) - 1)) % P
    x = _recover_x(y, sign)
    if x is None:
        x = _recover_x(y, 0)
    assert x is not None
    return (x, y, 1, x * y % P)


def cofactored(public: bytes, message: bytes, signature: bytes) -> bool:
    """[8][S]B = [8]R + [8][k]A, which RFC 8032 permits and the crypto objects spec's rule 14 doesn't use."""
    point_a, point_r = _lenient(public), _lenient(signature[:32])
    s = int.from_bytes(signature[32:], "little")
    k = int.from_bytes(hashlib.sha512(signature[:32] + public + message).digest(), "little") % L
    return _equal(_mul(8 * s, G), _mul(8, _add(point_r, _mul(k, point_a))))


def cofactorless(public: bytes, message: bytes, signature: bytes) -> bool:
    """[S]B = R + [k]A alone, with none of rule 14's other checks."""
    point_a, point_r = _lenient(public), _lenient(signature[:32])
    s = int.from_bytes(signature[32:], "little")
    k = int.from_bytes(hashlib.sha512(signature[:32] + public + message).digest(), "little") % L
    return _equal(_mul(s, G), _add(point_r, _mul(k, point_a)))


def self_test() -> None:
    """RFC 8032 section 7.1, tests 1 and 2."""
    tests = [
        (
            "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
            "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
            "",
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
        ),
        (
            "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
            "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
            "72",
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
        ),
    ]
    for secret, public, message, signature in tests:
        assert ed25519_public(bytes.fromhex(secret)).hex() == public
        assert ed25519_sign(bytes.fromhex(secret), bytes.fromhex(message)).hex() == signature
        assert ed25519_verify(bytes.fromhex(public), bytes.fromhex(message), bytes.fromhex(signature))
        assert not ed25519_verify(bytes.fromhex(public), bytes.fromhex(message) + b"x", bytes.fromhex(signature))
    # RFC 6979 section A.2.5: P-256 with SHA-256, the message "sample". Its s is high, so rule 15 takes it only as n - s.
    secret = int("c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721", 16)
    public = es256_public(secret)
    assert public.hex() == ("04" + "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6"
                            + "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299")
    r = int("efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716", 16)
    s = int("f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8", 16)
    assert not es256_verify(public, b"sample", r.to_bytes(32, "big") + s.to_bytes(32, "big"))
    assert es256_verify(public, b"sample", r.to_bytes(32, "big") + (N256 - s).to_bytes(32, "big"))
    assert es256_verify(public, b"sample", es256_sign(secret, b"sample")) and not es256_verify(public, b"samplf", es256_sign(secret, b"sample"))


# ES256 (crypto objects rule 15): ECDSA over P-256 with SHA-256 and a low s, for the log pins devices sign (rule 75).

P256 = 2**256 - 2**224 + 2**192 + 2**96 - 1
P256_B = int("5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b", 16)
N256 = int("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551", 16)
P256_G = (
    int("6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296", 16),
    int("4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5", 16),
)


def _p256_add(a: tuple[int, int] | None, b: tuple[int, int] | None) -> tuple[int, int] | None:
    """Affine addition on P-256, with None for the point at infinity."""
    if a is None or b is None:
        return b if a is None else a
    if a[0] == b[0] and (a[1] + b[1]) % P256 == 0:
        return None
    if a == b:
        slope = (3 * a[0] * a[0] - 3) * pow(2 * a[1], -1, P256) % P256
    else:
        slope = (b[1] - a[1]) * pow(b[0] - a[0], -1, P256) % P256
    x = (slope * slope - a[0] - b[0]) % P256
    return (x, (slope * (a[0] - x) - a[1]) % P256)


def _p256_mul(scalar: int, point: tuple[int, int] | None) -> tuple[int, int] | None:
    result = None
    while scalar > 0:
        if scalar & 1:
            result = _p256_add(result, point)
        point = _p256_add(point, point)
        scalar >>= 1
    return result


def es256_public(secret: int) -> bytes:
    point = _p256_mul(secret, P256_G)
    assert point is not None
    return b"\x04" + point[0].to_bytes(32, "big") + point[1].to_bytes(32, "big")


def es256_sign(secret: int, message: bytes) -> bytes:
    """A deterministic ECDSA signature with a low s; the nonce comes from the key and the message, which is enough for fixed vectors."""
    digest = int.from_bytes(sha256(message), "big")
    counter = 0
    while True:
        nonce = int.from_bytes(sha256(secret.to_bytes(32, "big") + message + bytes([counter])), "big") % N256
        point = _p256_mul(nonce, P256_G) if nonce else None
        r = point[0] % N256 if point is not None else 0
        s = pow(nonce, -1, N256) * (digest + r * secret) % N256 if r else 0
        if r and s:
            return r.to_bytes(32, "big") + min(s, N256 - s).to_bytes(32, "big")
        counter += 1


def es256_verify(public: bytes, message: bytes, signature: bytes) -> bool:
    """Rule 15 there: an uncompressed point on the curve, 1 <= r <= n - 1 and 1 <= s <= (n - 1) / 2, and the message hashed once."""
    if len(public) != 65 or public[0] != 4 or len(signature) != 64:
        return False
    x, y = int.from_bytes(public[1:33], "big"), int.from_bytes(public[33:], "big")
    if x >= P256 or y >= P256 or (y * y - (x * x * x - 3 * x + P256_B)) % P256 != 0:
        return False
    r, s = int.from_bytes(signature[:32], "big"), int.from_bytes(signature[32:], "big")
    if not (1 <= r <= N256 - 1 and 1 <= s <= (N256 - 1) // 2):
        return False
    w = pow(s, -1, N256)
    digest = int.from_bytes(sha256(message), "big")
    point = _p256_add(_p256_mul(digest * w % N256, P256_G), _p256_mul(r * w % N256, (x, y)))
    return point is not None and point[0] % N256 == r


# Terms.

is_id = full(r"[A-Za-z0-9_-]{1,64}")
is_name_text = full(r"[a-z][a-z0-9]*(-[a-z0-9]+)*")
is_decimal = full(r"0|[1-9][0-9]{0,15}")
is_routine_id = full(r"[A-Za-z0-9_-]{22}")
SCOPES = {"core", "conversation", "connectors", "files", "profile", "vault", "workspace"}


def is_text(value: Value) -> bool:
    return isinstance(value, str)


def is_name(value: Value) -> bool:
    return is_text(value) and len(value) <= 32 and is_name_text(value)


def is_id_value(value: Value) -> bool:
    return is_text(value) and is_id(value)


def is_scope(value: Value) -> bool:
    if not is_text(value):
        return False
    return value in SCOPES or (value.startswith("routine:") and is_routine_id(value[len("routine:") :]))


def is_int(value: Value, low: int, high: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def decimal(text: str, low: int, high: int) -> int | None:
    if not is_decimal(text):
        return None
    number = int(text)
    return number if low <= number <= high else None


def same(left: Value, right: Value) -> bool:
    """Equality of decoded values that tells booleans from integers and bytes from text, unlike Python's ==."""
    if isinstance(left, dict) and isinstance(right, dict):
        return left.keys() == right.keys() and all(same(left[key], right[key]) for key in left)
    if isinstance(left, list) and isinstance(right, list):
        return len(left) == len(right) and all(same(a, b) for a, b in zip(left, right, strict=True))
    return type(left) is type(right) and left == right


# The service-request signature (rules 11 to 15), made and checked by the Rust core.

LINE_ONE = "sylo-service-request/1"
SERVICE_HEADERS = ("sylo-key", "sylo-account", "sylo-time", "sylo-nonce", "sylo-signature")


def service_string(env: str, key: str, method: str, target: str, account: str, intent: str, time: str, nonce: str, body: bytes) -> str:
    return "\n".join([LINE_ONE, env, key, method, target, account, intent, time, nonce, b64u(sha256(body))])


def sign_request(secret: bytes, fields: dict[str, Value]) -> bytes:
    return ed25519_sign(secret, service_string(**fields).encode("utf-8"))


def verify_request(inputs: dict[str, Value]) -> dict[str, Value]:
    headers: dict[str, list[str]] = inputs["headers"]
    for name in SERVICE_HEADERS:
        require(len(headers.get(name, [])) == 1, "service_auth_malformed", f"{name} not exactly once")
    require(len(headers.get("sylo-intent", [])) <= 1, "service_auth_malformed", "sylo-intent more than once")
    key, account, time, nonce, signature = (headers[name][0] for name in SERVICE_HEADERS)
    intent = headers["sylo-intent"][0] if headers.get("sylo-intent") else None
    require(is_id(key), "service_auth_malformed", "key not id text")
    account_bytes = from_b64u(account)
    require(account_bytes is not None and len(account_bytes) == 32, "service_auth_malformed", "account not 32 bytes")
    require(decimal(time, 0, MAX_INT) is not None, "service_auth_malformed", "time not a decimal time")
    nonce_bytes, signature_bytes = from_b64u(nonce), from_b64u(signature)
    require(nonce_bytes is not None and len(nonce_bytes) == 16, "service_auth_malformed", "nonce not 16 bytes")
    require(signature_bytes is not None and len(signature_bytes) == 64, "service_auth_malformed", "signature not 64 bytes")
    if intent is not None:
        intent_bytes = from_b64u(intent)
        require(intent_bytes is not None and len(intent_bytes) == 32, "service_auth_malformed", "intent not 32 bytes")
    keys: dict[str, bytes] = inputs["keys"]
    require(key in keys, "unknown_service_key", "no such key")
    signed = service_string(inputs["env"], key, inputs["method"], inputs["target"], account, intent or "", time, nonce, inputs["body"])
    assert signature_bytes is not None
    require(ed25519_verify(keys[key], signed.encode("utf-8"), signature_bytes), "bad_signature", "signature doesn't verify")
    require(abs(int(time) - inputs["now"]) <= WINDOW, "stale_request", "outside the window")
    require(nonce not in inputs["seen"], "replayed_request", "nonce seen")
    return {"key": key, "account": account, "intent": intent}


# Place tokens (rule 141), made and checked by the Rust core.

PLACE_LINE = "sylo-place/1"
PLACE_WINDOW = 120000
PLACE_MEMBERS = {"country", "region", "city", "at", "key", "sig"}
is_country = full(r"[A-Z0-9]{2}")
PLACE_CONTROL = re.compile("[\x00-\x1f\x7f-\x9f]")


def is_place_part(value: Value) -> bool:
    return is_text(value) and 1 <= len(value) <= 64 and PLACE_CONTROL.search(value) is None


def place_input(env: str, key: str, at: int, country: str, region: str | None = None, city: str | None = None) -> str:
    return "\n".join([PLACE_LINE, env, key, str(at), country, region or "", city or ""])


def verify_place(inputs: dict[str, Value]) -> dict[str, Value]:
    token = inputs["place"]
    sig = from_b64u(token["sig"]) if is_text(token.get("sig")) else None
    shaped = (
        PLACE_MEMBERS >= token.keys() >= {"country", "at", "key", "sig"}
        and is_text(token["country"])
        and is_country(token["country"])
        and all(is_place_part(token[name]) for name in ("region", "city") if name in token)
        and is_int(token["at"], 0, MAX_INT)
        and is_id_value(token["key"])
        and sig is not None
        and len(sig) == 64
    )
    require(shaped, "place_refused", "not a place token's shape")
    assert sig is not None
    key = inputs["keys"].get(token["key"])
    require(key is not None and key["caller"] == "edge", "place_refused", "not one of the edge's keys")
    text = place_input(inputs["env"], token["key"], token["at"], token["country"], token.get("region"), token.get("city"))
    require(ed25519_verify(key["pk"], text.encode("utf-8"), sig), "place_refused", "the signature doesn't verify")
    require(abs(token["at"] - inputs["now"]) <= PLACE_WINDOW, "place_refused", "more than two minutes from now")
    return {name: token[name] for name in ("country", "region", "city") if name in token}


# Routes (rule 10 and the routes table).

SERVICE, APP, KEYRELEASE = "service", "app", "keyrelease"
# A joiner's request carries no credential, and only the pairing routes take one (rules 9 and 127).
JOINER = "joiner"
BOTH = (SERVICE, APP)
# A key-release request is a service request signed with a key the backend's list marks as the key-release Worker's (rules 9, 14 and 104), and
# from 1.50 a review request one signed with a key it marks as the review page's (rules 9, 14 and 180).
REVIEW = "review"
CALLERS = {"signature": SERVICE, "bearer": APP, "keyrelease": KEYRELEASE, "review": REVIEW}


class Route:
    def __init__(
        self,
        name: str,
        method: str,
        path: str,
        callers: tuple[str, ...],
        intent: str,
        limit: int,
        query: dict[str, Any],
        body: Any,
        proof: bool = False,
        server: str = "backend",
        required: tuple[str, ...] = (),
        joiner_body: Any = None,
    ) -> None:
        self.name, self.method, self.callers, self.intent, self.limit, self.query, self.body = name, method, callers, intent, limit, query, body
        self.proof, self.server, self.required, self.joiner_body = proof, server, required, joiner_body
        self.segments = path.strip("/").split("/")


def query_int(low: int, high: int) -> Callable[[str], int | None]:
    return lambda text: decimal(text, low, high)


def query_id(text: str) -> str | None:
    return text if is_id(text) else None


def query_key(text: str) -> str | None:
    """An idempotency key in a query: b64u of 16 bytes, kept as its text."""
    data = from_b64u(text)
    return text if data is not None and len(data) == 16 else None


def bytes_member(low: int, high: int) -> Callable[[Value], bytes | None]:
    def check(value: Value) -> bytes | None:
        data = from_b64u(value) if is_text(value) else None
        return data if data is not None and low <= len(data) <= high else None

    return check


def one_of(*values: str) -> Callable[[Value], Value]:
    return lambda value: value if is_text(value) and value in values else None


PLATFORMS = ("ios", "android", "windows", "macos", "linux", "web", "terminal")
MAX_CHANGESET_BYTES = 4194304
APNS_ENVIRONMENTS = ("development", "production")
NOTIFY_KINDS = ("message", "task", "card", "people")
is_apns_token = full(r"(?:[0-9a-f]{2}){8,100}")
is_fcm_token = full(r"[A-Za-z0-9_:-]{1,4096}")


def exactly(body: Value, members: dict[str, Callable[[Value], Value]]) -> dict[str, Value]:
    require(isinstance(body, dict) and set(body) == set(members), "invalid_request", "not exactly the listed members")
    out = {}
    for name, check in members.items():
        value = check(body[name])
        require(value is not None, "invalid_request", f"{name} breaks its rules")
        out[name] = value
    return out


def exactly_with(body: Value, members: dict[str, Callable[[Value], Value]], optional: dict[str, Callable[[Value], Value]]) -> dict[str, Value]:
    """`members`, then whichever of `optional` the body holds, and nothing else."""
    require(isinstance(body, dict) and set(members) <= set(body) <= set(members) | set(optional), "invalid_request", "not exactly the listed members")
    out = exactly({name: body[name] for name in members}, members)
    for name, check in optional.items():
        if name in body:
            value = check(body[name])
            require(value is not None, "invalid_request", f"{name} breaks its rules")
            out[name] = value
    return out


def edge_cancel_body(body: Value) -> dict[str, Value]:
    """Rule 91: at least one of a head and a statement, and nothing else."""
    members = {"head": bytes_member(1, 2097152), "cancel": bytes_member(1, 2048)}
    require(isinstance(body, dict) and 1 <= len(body) and set(body) <= set(members), "invalid_request", "not one or both of head and cancel")
    return exactly(body, {name: members[name] for name in body})


def push_token_body(body: Value) -> dict[str, Value]:
    """Rule 105: an APNs token with its environment, or an FCM token with none, and what its app opens, and nothing else."""
    apns = isinstance(body, dict) and body.get("service") == "apns"
    members: dict[str, Callable[[Value], Value]] = {
        "service": one_of("apns" if apns else "fcm"),
        "token": lambda value: value if is_text(value) and (is_apns_token(value) if apns else is_fcm_token(value)) else None,
    }
    if apns:
        members["environment"] = one_of(*APNS_ENVIRONMENTS)
    flag: Callable[[Value], Value] = lambda value: value if isinstance(value, bool) else None
    return exactly_with(body, members, {"sealed": flag, "chats": flag})


NOTICE_ENVELOPE_BYTES = 2304
CHAT_ALERT_BYTES = 2304


def notify_body(body: Value) -> dict[str, Value]:
    """Rule 108: a kind, and for a device whose app opens it a sealed notice (an id of 16 bytes, an envelope of 1 to 2304), and nothing else. Rule
    238: a chat's alert, whose one size says nothing of the message, and nothing else."""

    def notice(value: Value) -> Value:
        return exactly(value, {"id": bytes_member(16, 16), "envelope": bytes_member(1, NOTICE_ENVELOPE_BYTES)}) if isinstance(value, dict) else None

    if isinstance(body, dict) and body.get("kind") == "chat":
        return exactly(body, {"kind": one_of("chat"), "alert": bytes_member(CHAT_ALERT_BYTES, CHAT_ALERT_BYTES)})
    # Another person's item is told by its kind alone.
    alone = isinstance(body, dict) and body.get("kind") == "people"
    return exactly_with(body, {"kind": one_of(*NOTIFY_KINDS)}, {} if alone else {"notice": notice})


FEEDBACK_REASONS = ("offensive", "harmful", "inaccurate", "other")
SCREENSHOT_MAX = 4194304
PNG_SIGNATURE = bytes.fromhex("89504e470d0a1a0a")
JPEG_START = bytes.fromhex("ffd8ff")
is_printable = full(r"[\x20-\x7e]{1,64}")
is_commit = full(r"[0-9a-f]{7,40}")


def words(high: int) -> Callable[[Value], Value]:
    """Rule 114: 1 to `high` code points, none of them U+0000. Strict JSON refused a lone surrogate, so a str's length counts code points."""
    return lambda value: value if is_text(value) and 1 <= len(value) <= high and "\x00" not in value else None


def printable(value: Value) -> Value:
    return value if is_text(value) and is_printable(value) else None


def screenshot(value: Value) -> bytes | None:
    """Rule 114: an image's bytes, which begin as a PNG's or a JPEG's do."""
    data = bytes_member(1, SCREENSHOT_MAX)(value)
    return data if data is not None and (data.startswith(PNG_SIGNATURE) or data.startswith(JPEG_START)) else None


def feedback_build(value: Value) -> Value:
    """Rule 114: what the app is, a map of exactly its platform, its version and the optional members it has."""
    optional: dict[str, Callable[[Value], Value]] = {
        "native": printable,
        "os": printable,
        "update": printable,
        "commit": lambda item: item if is_text(item) and is_commit(item) else None,
    }
    if not isinstance(value, dict):
        return None
    members = {"platform": lambda item: item if is_name(item) else None, "version": printable}
    members.update({member: check for member, check in optional.items() if member in value})
    try:
        return exactly(value, members)
    except Refused:
        return None


PERSON_TARGETS = ("person", "request", "ask", "group", "group_message")
PERSON_REASONS = ("spam", "harassment", "hate", "sexual", "violence", "self_harm", "impersonation", "other")


EVIDENCE_ITEMS = 21
EVIDENCE_ITEM_BYTES = 61424
EVIDENCE_BYTES = 1048576


def evidence_member(value: Value) -> list[bytes] | None:
    """Rule 208: 1 to 21 items, each b64u of 1 to 61424 bytes, together at most 1048576. What an item is, the backend checks once it is decoded."""
    if not isinstance(value, list) or not 1 <= len(value) <= EVIDENCE_ITEMS:
        return None
    items = [bytes_member(1, EVIDENCE_ITEM_BYTES)(item) for item in value]
    if any(item is None for item in items) or sum(len(item) for item in items if item is not None) > EVIDENCE_BYTES:
        return None
    return [item for item in items if item is not None]


def feedback_body(body: Value) -> dict[str, Value]:
    """Rules 113 and 114: a reply's report, an issue, or from 1.50 a person report (rule 179), each with exactly its own members."""
    reply = isinstance(body, dict) and body.get("kind") == "reply"
    person = isinstance(body, dict) and body.get("kind") == "person"
    members: dict[str, Callable[[Value], Value]]
    if person:
        members = {"kind": one_of("person"), "target": one_of(*PERSON_TARGETS), "reason": one_of(*PERSON_REASONS), "account": bytes_member(32, 32)}
        # Rule 208, from 1.74: `evidence` and `okay`, both or neither, and an `okay` that is `true`.
        optional: dict[str, Callable[[Value], Value]] = {"note": words(1000), "evidence": evidence_member, "okay": lambda value: True if value is True else None}
        require(isinstance(body, dict) and ("evidence" in body) == ("okay" in body), "invalid_request", "evidence comes with okay, and okay with evidence")
    elif reply:
        members = {"kind": one_of("reply"), "reason": one_of(*FEEDBACK_REASONS), "reply": words(32000)}
        optional = {"note": words(1000)}
    else:
        members = {"kind": one_of("issue"), "text": words(4000), "build": feedback_build}
        optional = {"category": lambda value: value if is_name(value) else None, "screenshot": screenshot}
    members.update({member: check for member, check in optional.items() if isinstance(body, dict) and member in body})
    return exactly(body, members)


PAIRING_KINDS = ("device", "browser")
is_lookup = full(r"[2-9A-HJKMNP-Z]{4}")
is_terms_version = full(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def terms_version(value: Value) -> Value:
    """Rule 185: a day of the Gregorian calendar written YYYY-MM-DD."""
    if not (is_text(value) and is_terms_version(value)):
        return None
    year, month, day = (int(part) for part in value.split("-"))
    leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    days = [31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    return value if 1 <= month <= 12 and 1 <= day <= days[month - 1] else None


def reviewer_member(value: Value) -> Value:
    """Rule 180: the reviewer's email as the access check gave it, 3 to 320 code points with no control character."""
    control = any(ord(char) < 0x20 or 0x7F <= ord(char) <= 0x9F for char in value) if is_text(value) else True
    return value if is_text(value) and 3 <= len(value) <= 320 and not control else None


def reviewer_query(text: str) -> Value:
    """Rule 208, from 1.74: `get_evidence`'s reviewer, b64u of the UTF-8 of rule 180's reviewer (a target holds plain characters alone)."""
    data = from_b64u(text)
    try:
        spelled = data.decode("utf-8") if data is not None else None
    except UnicodeDecodeError:
        return None
    return reviewer_member(spelled) if spelled is not None else None


def group_name(value: Value) -> Value:
    """The chats spec, rule 38: a group's name, `g.` and b64u of 16 bytes."""
    if not (is_text(value) and value.startswith("g.")):
        return None
    data = from_b64u(value[2:])
    return value if data is not None and len(data) == 16 else None


def review_body(body: Value) -> dict[str, Value]:
    """Rule 182: the action, a person reason, the reviewer and optionally the reviewer's own words; from change `groups`, a `close` names the group
    the reviewer saw (rule 242), and no other action names one."""
    actions = ("dismiss", "warn", "restrict", "escalate", "close")
    members = {"action": one_of(*actions), "reason": one_of(*PERSON_REASONS), "reviewer": reviewer_member}
    if isinstance(body, dict) and body.get("action") == "close":
        members["chat"] = group_name
    return exactly_with(body, members, {"note": words(1000)})


def time_member(value: Value) -> Value:
    return value if is_int(value, 0, MAX_INT) else None


def text_member(value: Value) -> Value:
    return value if is_text(value) else None


def place_member(value: Value) -> Value:
    """Rule 141's token as `post_offer` carries it: its members' types alone; their own rules are verify_place's (place_refused)."""
    if not isinstance(value, dict):
        return None
    members: dict[str, Callable[[Value], Value]] = {
        "country": text_member,
        "at": time_member,
        "key": lambda item: item if is_id_value(item) else None,
        "sig": lambda item: item if is_text(item) and (data := from_b64u(item)) is not None and len(data) == 64 else None,
    }
    members.update({member: text_member for member in ("region", "city") if member in value})
    try:
        return exactly(value, members)
    except Refused:
        return None


def pairing_body(joiner: bool) -> Callable[[Value], dict[str, Value]]:
    """Rule 129: the pairing the initiator made, and a joiner's ticket (rule 127), present exactly in a joiner's request."""
    members: dict[str, Callable[[Value], Value]] = {
        "id": bytes_member(16, 16),
        "kind": one_of(*PAIRING_KINDS),
        "exp": time_member,
        "share": bytes_member(32, 32),
    }
    if joiner:
        members["ticket"] = bytes_member(32, 32)
    return lambda body: exactly(body, members)


def offer_body(body: Value) -> dict[str, Value]:
    """Rule 132: the ticket, the offer and the place, and a share, which only the route's own checks require or refuse."""
    members: dict[str, Callable[[Value], Value]] = {"ticket": bytes_member(32, 32), "offer": bytes_member(1, 8192), "place": place_member}
    if isinstance(body, dict) and "share" in body:
        members["share"] = bytes_member(32, 32)
    return exactly(body, members)


def approval_body(body: Value) -> dict[str, Value]:
    """Rule 136: the transfer, and a device's id or a grant (and `web`, true, beside a device); both pass here, and the route refuses them against the pairing's kind."""
    optional = {
        "device": bytes_member(16, 16),
        "grant": bytes_member(1, 4096),
        "head": bytes_member(1, 2097152),
        "web": lambda value: True if value is True else None,
    }
    present = {name: check for name, check in optional.items() if isinstance(body, dict) and name in body}
    require("device" in present or "grant" in present, "invalid_request", "neither a device nor a grant")
    require("head" not in present or "device" in present, "invalid_request", "a head without a device")
    require("web" not in present or "device" in present, "invalid_request", "web without a device")
    return exactly(body, {"transfer": bytes_member(1, 2105344), **present})


BOX_BYTES = 1024
CARDS_PER_PUT = 100


def contact_cards_body(body: Value) -> dict[str, Value]:
    """Rule 233, from 1.76: 1 to 100 entries, each `to`, an account id, `rev`, 1 to 4294967295, and `card`, a box of 1 to 1024 bytes; no `to` twice."""
    decoded = exactly(body, {"cards": lambda value: value if isinstance(value, list) else None})
    entries = decoded["cards"]
    require(1 <= len(entries) <= CARDS_PER_PUT, "invalid_request", "1 to 100 entries")
    out = []
    for entry in entries:
        require(isinstance(entry, dict), "invalid_request", "an entry is an object")
        out.append(exactly(entry, {"to": bytes_member(32, 32), "rev": lambda value: value if is_int(value, 1, MAX_U32) else None,
                                   "card": bytes_member(1, BOX_BYTES)}))
    require(len({item["to"] for item in out}) == len(out), "invalid_request", "a to that comes twice")
    return {"cards": out}


PHOTO_BYTES = 16896
PHOTOS_PER_PUT = 25


def contact_photos_body(body: Value) -> dict[str, Value]:
    """Rule 235, from 1.77: 1 to 25 entries, each `to`, an account id, `rev`, 1 to 4294967295, and `photo`, a box of 1 to 16896 bytes; no `to` twice."""
    decoded = exactly(body, {"photos": lambda value: value if isinstance(value, list) else None})
    entries = decoded["photos"]
    require(1 <= len(entries) <= PHOTOS_PER_PUT, "invalid_request", "1 to 25 entries")
    out = []
    for entry in entries:
        require(isinstance(entry, dict), "invalid_request", "an entry is an object")
        out.append(exactly(entry, {"to": bytes_member(32, 32), "rev": lambda value: value if is_int(value, 1, MAX_U32) else None,
                                   "photo": bytes_member(1, PHOTO_BYTES)}))
    require(len({item["to"] for item in out}) == len(out), "invalid_request", "a to that comes twice")
    return {"photos": out}


def body_changeset(body: dict[str, Value]) -> dict[str, Value]:
    decoded = exactly(body, {"id": bytes_member(16, 16), "changes": lambda value: value if isinstance(value, list) else None})
    changes = decoded["changes"]
    require(1 <= len(changes) <= 100, "invalid_request", "1 to 100 changes")
    seen: set[tuple[str, str, str]] = set()
    out, total = [], 0
    for change in changes:
        require(isinstance(change, dict), "invalid_request", "a change is an object")
        members: dict[str, Callable[[Value], Value]] = {
            "op": one_of("put", "delete", "rewrap"),
            "scope": lambda value: value if is_scope(value) else None,
            "kind": lambda value: value if is_name(value) else None,
            "id": lambda value: value if is_id_value(value) else None,
            "version": lambda value: value if is_int(value, 1, MAX_INT) else None,
        }
        if change.get("op") == "put":
            members["envelope"] = bytes_member(1, 1048576)
        if change.get("op") == "rewrap":
            members["header"] = bytes_member(1, 4096)
        item = exactly(change, members)
        address = (item["scope"], item["kind"], item["id"])
        require(address not in seen, "invalid_request", "a record changed twice")
        seen.add(address)
        total += len(item.get("envelope", b"")) + len(item.get("header", b""))
        out.append(item)
    require(total <= MAX_CHANGESET_BYTES, "invalid_request", "envelopes and headers over 4 MiB")
    return {"id": decoded["id"], "changes": out}


ROUTES = [
    Route("get_bundle", "GET", "/v1/bundle", (SERVICE, KEYRELEASE, APP), "refused", 0, {"from": query_int(0, MAX_U32), "limit": query_int(1, 100)}, None),
    Route("post_bundle_head", "POST", "/v1/bundle", (APP,), "app-only", 3145728, {},
          lambda body: exactly_with(body, {"head": bytes_member(1, 2097152)},
                                    {"wrap": bytes_member(1, 8192), "line": bytes_member(1, 2048), "card": bytes_member(1, 4096)})),
    Route("put_device", "PUT", "/v1/devices/{device}", (APP,), "app-only", 1024, {}, lambda body: exactly(body, {"platform": one_of(*PLATFORMS)}), True),
    Route("get_devices", "GET", "/v1/devices", (APP,), "app-only", 0, {}, None),
    Route("delete_device", "DELETE", "/v1/devices/{device}", (APP,), "app-only", 0, {}, None, True),
    Route("post_intent", "POST", "/v1/intents", (SERVICE,), "refused", 16384, {}, lambda body: exactly(body, {"intent": bytes_member(1, 4096)})),
    Route("post_changeset", "POST", "/v1/changesets", BOTH, "needed", 6291456, {}, body_changeset, True),
    Route("get_record", "GET", "/v1/records/{scope}/{kind}/{id}", BOTH, "needed", 0, {}, None),
    Route("list_records", "GET", "/v1/records/{scope}/{kind}", BOTH, "needed", 0, {"after": query_id, "limit": query_int(1, 100)}, None),
    Route("get_changes", "GET", "/v1/changes", BOTH, "needed", 0, {"after": query_int(0, MAX_INT), "limit": query_int(1, 1000)}, None),
    Route("get_epochs", "GET", "/v1/epochs", (APP,), "app-only", 0, {}, None),
    Route("get_usage", "GET", "/v1/usage", BOTH, "needed", 0, {}, None),
    Route("get_plan", "GET", "/v1/plan", (SERVICE,), "refused", 0, {}, None),
    Route(
        "put_storage_room",
        "PUT",
        "/v1/usage/room",
        (SERVICE,),
        "refused",
        256,
        {},
        lambda body: exactly_with(body, {"extra": lambda value: value if is_int(value, 0, 10**12) else None}, {"test_limit": lambda value: NULL if value is None else (value if is_int(value, 1000000, MAX_INT) else None),
                                                                                                                       "docs": lambda value: value if value in ("blobs", "object") else None}),
    ),
    Route("put_blob", "PUT", "/v1/blobs/{id}", BOTH, "needed", 67108864, {}, "bytes", True),
    Route("get_blob", "GET", "/v1/blobs/{id}", BOTH, "needed", 0, {}, None),
    Route(
        "rewrap_blob",
        "POST",
        "/v1/blobs/{id}/rewrap",
        BOTH,
        "needed",
        8192,
        {},
        lambda body: exactly(body, {"id": bytes_member(16, 16), "header": bytes_member(1, 4096)}),
        True,
    ),
    Route("delete_blob", "DELETE", "/v1/blobs/{id}", BOTH, "needed", 0, {"idem": query_key}, None, True, required=("idem",)),
    Route(
        "post_unlock_log",
        "POST",
        "/v1/unlock-log",
        BOTH,
        "needed",
        131072,
        {},
        lambda body: exactly(body, {"id": bytes_member(16, 16), "envelope": bytes_member(1, 65536)}),
        True,
    ),
    Route("get_unlock_log", "GET", "/v1/unlock-log", (APP,), "app-only", 0, {"after": query_int(0, MAX_INT), "limit": query_int(1, 100)}, None),
    Route("post_cancel", "POST", "/v1/cancels", BOTH, "refused", 4096, {}, lambda body: exactly(body, {"cancel": bytes_member(1, 2048)})),
    Route("put_ark_wrap", "PUT", "/v1/ark-wrap", (APP,), "app-only", 16384, {}, lambda body: exactly(body, {"wrap": bytes_member(1, 8192)}), True),
    Route("get_ark_wrap", "GET", "/v1/ark-wrap", (APP,), "app-only", 0, {}, None),
    Route(
        "put_deposit",
        "POST",
        "/v1/deposits",
        (APP,),
        "app-only",
        32768,
        {},
        lambda body: exactly(body, {"intent": bytes_member(1, 4096), "deposit": bytes_member(1, 8208)}),
        True,
    ),
    Route("get_deposit", "GET", "/v1/deposits/{intent}", (KEYRELEASE,), "refused", 0, {}, None),
    Route("delete_deposit", "DELETE", "/v1/deposits/{intent}", (APP,), "app-only", 0, {}, None, True),
    Route("put_push_token", "PUT", "/v1/devices/{device}/push", (APP,), "app-only", 8192, {}, push_token_body, True),
    Route("delete_push_token", "DELETE", "/v1/devices/{device}/push", (APP,), "app-only", 0, {}, None, True),
    Route("post_notify", "POST", "/v1/notify", (SERVICE,), "refused", 4096, {}, notify_body),
    Route("post_feedback", "POST", "/v1/feedback", (APP,), "app-only", 6291456, {}, feedback_body),
    # A deletion and its cancel take a presence key's proof (rules 118 and 119), which only the proof's own check (rule 86, step 5) tells apart.
    Route("post_deletion", "POST", "/v1/deletion", (APP,), "app-only", 0, {}, None, True),
    Route("delete_deletion", "DELETE", "/v1/deletion", (APP,), "app-only", 0, {}, None, True),
    Route("get_deletion", "GET", "/v1/deletion", (APP,), "app-only", 0, {}, None),
    # The join notice (rule 154): asked by a device on no head yet, so with no proof, and read with none.
    Route("post_join_notice", "POST", "/v1/join-notice", (APP,), "app-only", 0, {}, None),
    Route("get_join_notice", "GET", "/v1/join-notice", (APP,), "app-only", 0, {}, None),
    # The pairing routes (rules 127 to 137), added in 1.6: an approver's app and a joiner, which carries no credential.
    Route("post_pairing", "POST", "/v1/pairings", (APP, JOINER), "app-only", 1024, {}, pairing_body(False), True, joiner_body=pairing_body(True)),
    Route("find_pairing", "GET", "/v1/pairings/find/{lookup}", (APP, JOINER), "app-only", 0, {}, None),
    Route("post_answer", "POST", "/v1/pairings/{pairing}/answer", (APP,), "app-only", 1024, {}, lambda body: exactly(body, {"share": bytes_member(32, 32)}),
          True),
    Route("post_offer", "POST", "/v1/pairings/{pairing}/offer", (JOINER,), "app-only", 16384, {}, offer_body),
    Route("poll_pairing", "POST", "/v1/pairings/{pairing}/poll", (JOINER,), "app-only", 1024, {}, lambda body: exactly(body, {"ticket": bytes_member(32, 32)})),
    Route("get_pairing", "GET", "/v1/pairings/{pairing}", (APP,), "app-only", 0, {}, None),
    Route("post_approval", "POST", "/v1/pairings/{pairing}/approval", (APP,), "app-only", 3145728, {}, approval_body, True),
    Route("delete_pairing", "DELETE", "/v1/pairings/{pairing}", (APP,), "app-only", 0, {}, None, True),
    # People (rules 178 to 188), added in 1.50: blocks, the review page's routes, standing, the terms record, and invites below.
    Route("put_block", "PUT", "/v1/blocks/{account}", (APP,), "app-only", 0, {}, None, True),
    Route("delete_block", "DELETE", "/v1/blocks/{account}", (APP,), "app-only", 0, {}, None, True),
    Route("list_blocks", "GET", "/v1/blocks", (APP,), "app-only", 0, {"after": lambda text: PARAMS["account"](text), "limit": query_int(1, 1000)}, None),
    Route("list_reports", "GET", "/v1/ops/reports", (REVIEW,), "refused", 0, {"after": lambda text: PARAMS["report"](text), "limit": query_int(1, 100)},
          None),
    Route("post_review", "POST", "/v1/ops/reports/{report}/review", (REVIEW,), "refused", 4096, {}, review_body),
    Route("post_lift", "POST", "/v1/ops/restrictions/{account}/lift", (REVIEW,), "refused", 4096, {},
          lambda body: exactly(body, {"reviewer": reviewer_member, "note": words(1000)})),
    Route("get_standing", "GET", "/v1/standing", (APP,), "app-only", 0, {}, None),
    Route("put_terms", "PUT", "/v1/terms", (APP,), "app-only", 256, {}, lambda body: exactly(body, {"version": terms_version}), True),
    # The AI consent record (rules 220 and 221), added in 1.64: its version, a day, and no word of the disclosure.
    Route("put_ai_consent", "PUT", "/v1/ai-consent", (APP,), "app-only", 256, {}, lambda body: exactly(body, {"version": terms_version}), True),
    Route("delete_ai_consent", "DELETE", "/v1/ai-consent", (APP,), "app-only", 0, {}, None, True),
    # Invites (rules 186 to 188), added in 1.50: an invite's id, kind and lookup, and a redemption's lookup key, and nothing else; from 1.76 the
    # invite card's box, and a redemption's join proof, first id and card box.
    Route("post_invite", "POST", "/v1/invites", (APP,), "app-only", 4096, {},
          lambda body: exactly(body, {"id": bytes_member(16, 16), "kind": one_of("person"), "lookup": bytes_member(32, 32),
                                      "card": bytes_member(1, BOX_BYTES)}), True),
    Route("delete_invite", "DELETE", "/v1/invites/{invite}", (APP,), "app-only", 0, {}, None, True),
    Route("list_invites", "GET", "/v1/invites", (APP,), "app-only", 0, {"after": lambda text: PARAMS["invite"](text), "limit": query_int(1, 100)}, None),
    Route("post_redemption", "POST", "/v1/invites/{invite}/redemption", (APP,), "app-only", 4096, {},
          lambda body: exactly(body, {"lookup_key": bytes_member(32, 32), "proof": bytes_member(32, 32), "first": bytes_member(32, 32),
                                      "card": bytes_member(1, BOX_BYTES)}), True),
    # Looks, "Not them", contacts and their cards (rules 229 to 233), added in 1.76. A look writes nothing and takes no proof.
    Route("post_invite_peek", "POST", "/v1/invites/{invite}/peek", (APP,), "app-only", 1024, {},
          lambda body: exactly_with(body, {"lookup_key": bytes_member(32, 32)}, {"n": lambda value: value if is_int(value, 0, MAX_U32) else None})),
    Route("post_invite_undo", "POST", "/v1/invites/{invite}/undo", (APP,), "app-only", 0, {}, None, True),
    Route("list_redemptions", "GET", "/v1/invites/redeemed", (APP,), "app-only", 0,
          {"after": lambda text: PARAMS["invite"](text), "limit": query_int(1, 100)}, None),
    Route("list_contacts", "GET", "/v1/contacts", (APP,), "app-only", 0, {"after": lambda text: PARAMS["account"](text), "limit": query_int(1, 1000)},
          None),
    Route("delete_contact", "DELETE", "/v1/contacts/{account}", (APP,), "app-only", 0, {}, None, True),
    Route("put_contact_cards", "PUT", "/v1/contact-cards", (APP,), "app-only", 262144, {}, contact_cards_body, True),
    Route("list_contact_cards", "GET", "/v1/contact-cards", (APP,), "app-only", 0, {"after": query_int(0, MAX_INT), "limit": query_int(1, 100)}, None),
    Route("put_contact_photos", "PUT", "/v1/contact-photos", (APP,), "app-only", 589824, {}, contact_photos_body, True),
    Route("list_contact_photos", "GET", "/v1/contact-photos", (APP,), "app-only", 0, {"after": query_int(0, MAX_INT), "limit": query_int(1, 25)}, None),
    # The person record (rules 203 to 207 and 209; rule 208's routes come with its code), added in 1.54. `get_people_self` comes before
    # `get_person`, whose path would take `self` as an account.
    Route("put_card", "PUT", "/v1/people/card", (APP,), "app-only", 8192, {}, lambda body: exactly(body, {"card": bytes_member(1, 4096)}), True),
    Route("put_line", "PUT", "/v1/people/line", (APP,), "app-only", 4096, {}, lambda body: exactly(body, {"statement": bytes_member(1, 2048)}), True),
    Route("put_talk_card", "PUT", "/v1/people/talk-card", (APP,), "app-only", 4096, {}, lambda body: exactly(body, {"card": bytes_member(1, 2048)}), True),
    Route("get_people_self", "GET", "/v1/people/self", (SERVICE,), "refused", 0, {}, None),
    Route("get_person", "GET", "/v1/people/{account}", BOTH, "refused", 0, {"n": query_int(0, MAX_U32)}, None),
    Route("get_evidence", "GET", "/v1/ops/reports/{report}/evidence", (REVIEW,), "refused", 0, {"reviewer": reviewer_query}, None, required=("reviewer",)),
    Route("list_cards", "GET", "/v1/ops/people/{account}/cards", (REVIEW,), "refused", 0, {"before": query_int(0, MAX_U32), "seq": query_int(1, MAX_INT), "limit": query_int(1, 100)},
          None),
    # The edge's routes (rule 90): no credentials.
    Route("edge_cancel", "POST", "/v1/cancel/{account}", (), "none", 3145728, {}, lambda body: edge_cancel_body(body), server="edge"),
    Route("edge_heads", "GET", "/v1/heads/{account}", (), "none", 0, {"from": query_int(0, MAX_U32), "limit": query_int(1, 100)}, None, server="edge"),
    Route("edge_place", "GET", "/v1/place", (), "none", 0, {}, None, server="edge"),
]

PLAIN = r"[A-Za-z0-9_:-]+"
is_target = full(rf"(/{PLAIN})+(\?[a-z]+={PLAIN}(&[a-z]+={PLAIN})*)?")
PARAMS = {
    "account": lambda text: text if (data := from_b64u(text)) is not None and len(data) == 32 else None,
    "intent": lambda text: text if (data := from_b64u(text)) is not None and len(data) == 32 else None,
    "device": lambda text: text if (data := from_b64u(text)) is not None and len(data) == 16 else None,
    "scope": lambda text: text if is_scope(text) else None,
    "kind": lambda text: text if is_name(text) else None,
    "id": lambda text: text if is_id(text) else None,
    "lookup": lambda text: text if is_lookup(text) else None,
    "pairing": lambda text: text if (data := from_b64u(text)) is not None and len(data) == 16 else None,
    "report": lambda text: text if (data := from_b64u(text)) is not None and len(data) == 16 else None,
    "invite": lambda text: text if (data := from_b64u(text)) is not None and len(data) == 16 else None,
}


def json_depth(text: str) -> int:
    """How deep arrays and objects nest, counting brackets outside strings: the body itself is at depth 1."""
    depth = deepest = 0
    in_string = escaped = False
    for char in text:
        if in_string:
            escaped, in_string = (False, True) if escaped else (char == "\\", char != '"')
        elif char == '"':
            in_string = True
        elif char in "[{":
            depth += 1
            deepest = max(deepest, depth)
        elif char in "]}":
            depth -= 1
    return deepest


def strict_json(text: str) -> Value:
    require(json_depth(text) <= MAX_DEPTH, "malformed", "nested deeper than 16")

    def pairs(items: list[tuple[str, Value]]) -> dict[str, Value]:
        require(len({name for name, _ in items}) == len(items), "malformed", "a member name repeats")
        return dict(items)

    def refuse(_: str) -> Value:
        raise Refused("malformed", "not an integer literal")

    def integer(token: str) -> int:
        number = int(token)
        require(token != "-0" and abs(number) <= MAX_INT, "malformed", "integer out of range or -0")
        return number

    try:
        value = json.loads(text, object_pairs_hook=pairs, parse_float=refuse, parse_constant=refuse, parse_int=integer)
    except ValueError as error:
        raise Refused("malformed", "not JSON") from error
    well_formed(value)
    require(isinstance(value, dict), "malformed", "not an object")
    return value


def well_formed(value: Value) -> None:
    texts = [value] if isinstance(value, str) else []
    if isinstance(value, dict):
        texts += list(value)
        for item in value.values():
            well_formed(item)
    elif isinstance(value, list):
        for item in value:
            well_formed(item)
    for text in texts:
        try:
            text.encode("utf-8")
        except UnicodeEncodeError as error:
            raise Refused("malformed", "an unpaired surrogate") from error


def request_body(inputs: dict[str, Value]) -> str | None:
    body = inputs.get("body")
    if body is None:
        return None
    zeros = inputs.get("zeros")
    if zeros is not None:
        body = body.replace("$zeros", b64u(bytes(zeros)))
    return body + " " * inputs.get("pad", 0)


# The headers of rules 82 and 85, by their input names, with the most bytes each may hold.
ACTIVATION_HEADERS = {"activation": 2048, "activation_request": 2048, "receipt": 4096}
PROOF_LIMIT = 2048


def header_bytes(text: str, high: int) -> bool:
    data = from_b64u(text)
    return data is not None and 1 <= len(data) <= high


def decode_request(inputs: dict[str, Value]) -> dict[str, Value]:
    server, method, target = inputs.get("server", "backend"), inputs["method"], inputs["target"]
    body = request_body(inputs)
    require(is_target(target), "invalid_request", "not a target")
    path, _, query = target.partition("?")
    segments = path.strip("/").split("/")
    candidates = (r for r in ROUTES if r.server == server and r.method == method and len(r.segments) == len(segments))
    route = next((r for r in candidates if matches(r.segments, segments)), None)
    require(route is not None, "not_found", "no route")
    assert route is not None
    size = len(body.encode("utf-8", "surrogatepass")) if body is not None else 0
    require(size <= route.limit, "too_large", "body over the limit")
    if server == "edge":
        require(inputs["credentials"] == "none", "invalid_request", "a credential on the edge's routes")
        params = read_params(route, segments, query)
        return decoded_request(route, params, body, inputs)
    credentials = inputs["credentials"]
    caller = JOINER if credentials == "none" and JOINER in route.callers else CALLERS.get(credentials)
    require(caller is not None, "unauthenticated", "neither or both credentials")
    require(caller in route.callers, "caller_not_allowed", "caller")
    params = read_params(route, segments, query)
    takes_intent = caller == SERVICE and route.intent == "needed"
    intent = inputs.get("intent")
    require(intent is None or takes_intent, "invalid_request", "an intent where none is taken")
    for name, high in ACTIVATION_HEADERS.items():
        if inputs.get(name) is not None:
            require(takes_intent, "invalid_request", "an activation header where none is taken")
            require(header_bytes(inputs[name], high), "invalid_request", f"{name} breaks its format")
    takes_proof = caller == APP and route.proof
    proof = inputs.get("proof")
    if proof is not None:
        require(takes_proof, "invalid_request", "a proof where none is taken")
        require(header_bytes(proof, PROOF_LIMIT), "invalid_request", "proof breaks its format")
    decoded = decoded_request(route, params, body, inputs, caller)
    if takes_intent:
        require(intent is not None, "intent_required", "no intent")
        activation = inputs.get("activation") is not None and inputs.get("activation_request") is not None
        require(activation, "activation_required", "no activation key or activation request")
    require(not takes_proof or proof is not None, "proof_required", "no proof")
    return decoded


def read_params(route: Route, segments: list[str], query: str) -> dict[str, Value]:
    params: dict[str, Value] = {}
    for pattern, segment in zip(route.segments, segments, strict=True):
        if pattern.startswith("{"):
            name = pattern[1:-1]
            value = PARAMS[name](segment)
            require(value is not None, "invalid_request", f"path {name}")
            params[name] = value
    if query:
        for member in query.split("&"):
            name, _, text = member.partition("=")
            require(name in route.query and name not in params, "invalid_request", f"query {name}")
            value = route.query[name](text)
            require(value is not None, "invalid_request", f"query {name} value")
            params[name] = value
    for name in route.required:
        require(name in params, "invalid_request", f"query {name} missing")
    return params


def decoded_request(route: Route, params: dict[str, Value], body: str | None, inputs: dict[str, Value], caller: str | None = None) -> dict[str, Value]:
    schema = route.joiner_body if caller == JOINER and route.joiner_body is not None else route.body
    decoded = schema(strict_json(body if body is not None else "")) if callable(schema) else None
    if "zeros" in inputs:
        return {"route": route.name, "params": params}
    return {"route": route.name, "params": params, "body": decoded}


def matches(pattern: list[str], segments: list[str]) -> bool:
    return all(p.startswith("{") or p == s for p, s in zip(pattern, segments, strict=True))


# The activation's checks around the crypto objects spec's verify_activation_request (rule 83, steps 1 and 3).


def check_activation(inputs: dict[str, Value]) -> dict[str, Value]:
    session = inputs["kind"] in ("session", "sub")
    require(not (session and inputs["receipt"]), "invalid_request", "a receipt under a session or sub-intent")
    require(decimal(inputs["time"], 0, MAX_INT) == inputs["at"], "activation_refused", "at isn't the request's time")
    require(from_b64u(inputs["nonce"]) == inputs["request_nonce"], "activation_refused", "nonce isn't the request's")
    return {"accepted": True}


# The read and write rules (rules 57, 58, 60 and 62).


def named_epochs(granted: list[dict[str, Value]], scope: str) -> set[int]:
    return {pair["epoch"] for pair in granted if pair["scope"] == scope}


def authorize_read(inputs: dict[str, Value]) -> dict[str, Value]:
    named = named_epochs(inputs["granted"], inputs["scope"])
    require(bool(named), "not_in_intent", "scope not named")
    if inputs.get("blob"):
        assert len(inputs["epochs"]) == 1
        require(inputs["epochs"][0] in named, "epoch_not_granted", "the blob's epoch isn't named")
    left = inputs["reads"] - inputs["used"]
    served: list[bool] = []
    for epoch in inputs["epochs"]:
        serve = epoch is not None and epoch in named
        if serve and left <= 0:
            require(len(served) > 0, "read_budget_exhausted", "no reads left for the first record of the page")
            break
        served.append(serve)
        left -= serve
    return {"served": served, "used": inputs["reads"] - left}


def authorize_write(inputs: dict[str, Value]) -> dict[str, Value]:
    for change in inputs["changes"]:
        named = named_epochs(inputs["granted"], change["scope"])
        require(change["scope"] != "vault", "not_in_intent", "vault")
        require(bool(named), "not_in_intent", "scope not named")
        if change["op"] == "rewrap":
            require(change["from"] in named and change["epoch"] in named, "not_in_intent", "a re-wrap's epochs not both named")
    return {"allowed": True}


# Epochs (rule 33, and the crypto objects spec's rule 24).


def writable_epochs(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 33: the epochs current (crypto objects rule 24) at some moment within 120000 ms of now, either way, newest first."""
    now = inputs["now"]
    entries = [e for e in inputs["entries"] if e["scope"] == inputs["scope"]]
    started = [e for e in entries if e["from"] <= now - SKEW]
    first = [max(started, key=lambda e: e["from"])] if started else []
    within = [e for e in entries if now - SKEW < e["from"] <= now + SKEW]
    return {"epochs": sorted((e["epoch"] for e in first + within), reverse=True)}


def log_epoch(inputs: dict[str, Value]) -> dict[str, Value]:
    current = [e for e in inputs["entries"] if e["scope"] == "core" and e["from"] <= inputs["now"]]
    require(bool(current), "log_unavailable", "no current core epoch")
    latest = max(current, key=lambda e: e["from"])
    require(latest["kem"] == KEM_X25519, "log_unavailable", "the current core epoch's KEM isn't one the backend seals with")
    return {"epoch": latest["epoch"]}


# Envelope checks (rules 35 and 36) over a header the crypto objects spec's decode_object gave.

RECIPIENT_MEMBERS = ("kem", "kid", "enc", "wrap")


def writable_entry(header: dict[str, Value], writable: list[dict[str, Value]]) -> dict[str, Value] | None:
    """The writable epoch the header is sealed to: its key id and its KEM both match, or None."""
    return next((w for w in writable if same(header["kid"], w["kid"]) and header["kem"] == w["kem"]), None)


def check_envelope(inputs: dict[str, Value]) -> dict[str, Value]:
    header = inputs["header"]
    require(same(header["ctx"], inputs["context"]), "wrong_context", "context differs")
    require(writable_entry(header, inputs["writable"]) is not None, "wrong_epoch", "kid not writable, or its KEM not the epoch's")
    log_entry = isinstance(inputs["context"], dict) and inputs["context"].get("use") == "unlock-log"
    require(log_entry or header.get("auth") is True, "not_authenticated", "no auth")
    return {"accepted": True}


# What a reader opens a record, blob or Unlock Log entry with (rules 32, 47 and 67): the address it asked for, and an epoch of that scope.


def reader_context(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 32: the record context a reader expects, from its own request; an answer labelled with another address is refused."""
    request, answer = inputs["request"], inputs["answer"]
    for member in ("scope", "kind", "id"):
        require(member not in request or same(answer[member], request[member]), "wrong_context", f"the answer's {member} isn't the one asked for")
    context = {"use": "record", "scope": request["scope"], "kind": request["kind"], "id": answer["id"], "version": answer["version"]}
    return {"context": context}


def replay(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rules 39.1, 49.1, 51.1, 52.1 and 68.1: what a kept idempotency key says of a request carrying it."""
    kept = inputs.get("kept")
    if kept is None:
        return {"replayed": False}
    require(same(kept["target"], inputs["target"]) and same(kept["body"], inputs["body"]), "id_reused", "the key was used for another target or body")
    return {"replayed": True}


def restore_use(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 41: a blob opens under a dropped epoch only when the hand-off names it with these bytes and a record the device holds names it."""
    address = {"id": inputs["id"], "scope": inputs["scope"]}
    handed = any(same(entry, {**address, "digest": inputs["digest"]}) for entry in inputs["handoff"])
    named = any(same(entry, address) for entry in inputs["named"])
    return {"use": "restored" if handed and named else "read"}


def handoff_input(env: str, account: bytes, request: bytes, records: list[dict[str, Value]], blobs: list[dict[str, Value]]) -> bytes:
    """Rule 41: what the environment's restore key signs, over the environment, the request it answers and every item it hands over."""
    return cbor(["sylo/v1/restore-handoff", env, account, request, records, blobs])


def verify_handoff(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 41: a device takes a hand-off only for the request it has pending, signed by a restore key its build carries, and then only once."""
    handoff, pending = inputs["handoff"], inputs.get("pending")
    require(pending is not None and same(handoff["request"], pending), "handoff_refused", "not the request the device has pending")
    records = [{"scope": r["scope"], "kind": r["kind"], "id": r["id"], "version": r["version"], "digest": sha256(r["envelope"])} for r in handoff["records"]]
    message = handoff_input(inputs["env"], inputs["account"], handoff["request"], records, handoff["blobs"])
    valid = len(handoff["sig"]) == 64 and any(ed25519_verify(key, message, handoff["sig"]) for key in inputs["keys"])
    require(valid, "handoff_refused", "no restore key of the build signed it")
    return {"records": records, "blobs": handoff["blobs"]}


HEAD_WAIT = 30000


def head_push(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 22: whether a device sends a head that drops an epoch or removes a device or key to both objects, from what the backend answered.

    `answer` is `stored`, a code the backend refused with, or null while it gives none; `waited` how long the device has tried; `chain` what the
    chain it fetched once more holds at that seq: `own` (its own head: stored after all), `other` (another head, verified: a conflict, so it
    signs again on top of it) or `none` (no head there, or a fetch that failed or didn't answer within those 30000 ms: it sends the head anyway
    and tells the person)."""
    answer = inputs["answer"]
    if answer == "stored":
        return {"push": True, "resign": False, "tell": False}
    if answer in (None, "unavailable", "internal") and inputs["waited"] < HEAD_WAIT:
        return {"push": False, "resign": False, "tell": False}
    if inputs["chain"] == "own":
        return {"push": True, "resign": False, "tell": False}
    if inputs["chain"] == "other":
        return {"push": False, "resign": True, "tell": False}
    return {"push": True, "resign": False, "tell": True}


def sylo_epochs(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 32: the released secrets your Sylo opens with, those whose epoch its pinned last head lists, each entry matched whole."""
    return {"epochs": [entry for entry in inputs["released"] if any(same(entry, listed) for listed in inputs["pinned"])]}


def reader_epoch(inputs: dict[str, Value]) -> dict[str, Value]:
    header, scope = inputs["header"], inputs["scope"]
    # Rule 32: epochs since dropped open only what a restore hands a device, and Unlock Log entries, which are never re-wrapped.
    searched = inputs["epochs"] + (inputs.get("dropped", []) if inputs.get("use", "read") in ("restored", "log") else [])
    entry = next((e for e in searched if e["scope"] == scope and same(e["kid"], header["kid"]) and e["kem"] == header["kem"]), None)
    require(entry is not None, "wrong_recipient", "not sealed to an epoch of the expected scope")
    assert entry is not None
    return {"epoch": entry["epoch"]}


def check_rewrap(inputs: dict[str, Value]) -> dict[str, Value]:
    def rest(header: dict[str, Value]) -> dict[str, Value]:
        return {key: value for key, value in header.items() if key not in RECIPIENT_MEMBERS}

    require(same(rest(inputs["stored"]), rest(inputs["header"])), "rewrap_mismatch", "more than the recipient changed")
    target = writable_entry(inputs["header"], inputs["writable"])
    require(target is not None, "wrong_epoch", "kid not writable, or its KEM not the epoch's")
    assert target is not None
    stored_epoch = inputs["stored_epoch"]
    require(stored_epoch is None or target["epoch"] > stored_epoch, "wrong_epoch", "not forward")
    return {"accepted": True}


# A changeset's own checks (rule 39), over what the backend holds: the id's replay, each record's newest version and the writable epochs.

DELETION_BYTES = 256


def net_change(changes: list[dict[str, Value]], stored: list[dict[str, Value]], filling_only: bool = False) -> int:
    """Rule 39.6: the new newest versions and deletion rows less what they replace, a delete's row counting at most what it deletes.
    With `filling_only`, the net change of the records that fill the Drive alone."""
    total = 0
    for change, record in zip(changes, stored, strict=True):
        if filling_only and not is_filling_record(change["scope"], change["kind"]):
            continue
        new = min(DELETION_BYTES, record["size"]) if change["op"] == "delete" else change["size"]
        total += new - record["size"]
    return total


def is_filling_record(scope: str, kind: str) -> bool:
    """Rule 39.6: a record of scope `files`, or an app's saved items in `core`, fills the Drive; every other record is living."""
    return scope == "files" or (scope == "core" and kind in ("app-kv", "app-table", "app-key", "artifact"))


def check_changeset(inputs: dict[str, Value]) -> dict[str, Value]:
    service = inputs["caller"] == SERVICE
    if inputs["replay"] == "same":
        return {"replayed": True, "logged": False}
    require(inputs["replay"] == "none", "id_reused", "applied before with another body")
    changes, stored, writable = inputs["changes"], inputs["stored"], inputs["writable"]
    for change in changes:
        if change["op"] == "put":
            context = {"use": "record", "scope": change["scope"], "kind": change["kind"], "id": change["id"], "version": change["version"]}
            check_envelope({"header": change["header"], "context": context, "writable": writable.get(change["scope"], [])})
    for change in changes:
        named = named_epochs(inputs["granted"], change["scope"])
        require(not service or (change["scope"] != "vault" and bool(named)), "not_in_intent", "a scope the intent doesn't name, or vault")
    for change, record in zip(changes, stored, strict=True):
        newest = record["version"] if change["op"] == "rewrap" else record["version"] + 1
        envelope_newest = change["op"] == "put" or record["header"] is not None
        require(change["version"] == newest and envelope_newest, "version_conflict", "a version that doesn't follow")
    for change, record in zip(changes, stored, strict=True):
        if change["op"] == "rewrap":
            entries = writable.get(change["scope"], [])
            check_rewrap({"stored": record["header"], "header": change["header"], "stored_epoch": record["epoch"], "writable": entries})
            target = writable_entry(change["header"], entries)
            assert target is not None
            named = named_epochs(inputs["granted"], change["scope"])
            require(not service or (record["epoch"] in named and target["epoch"] in named), "not_in_intent", "a re-wrap's epochs not both named")
    adds, fills = net_change(changes, stored), net_change(changes, stored, filling_only=True)
    require(fills <= 0 or fills <= inputs["quota_left"], "quota_exceeded", "what fills the Drive past the quota")
    require(adds <= 0 or adds <= inputs["records_left"], "quota_exceeded", "past the quota, the records' sub-cap")
    destructive = any(c["op"] == "rewrap" or r["header"] is not None for c, r in zip(changes, stored, strict=True))
    require(not (service and destructive) or inputs["log_available"], "log_unavailable", "no entry to log a destructive write")
    return {"replayed": False, "logged": service and destructive}


# Contexts (rules 32, 47 and 67) and the Unlock Log (rules 64 to 72).


def context(inputs: dict[str, Value]) -> bytes:
    return cbor(dict(inputs))


def log_pin_input(account: bytes, seq: int, digest: bytes) -> bytes:
    """Rule 75: what a device signs for the log pin it carries."""
    return cbor(["sylo/v1/unlock-log-pin", account, seq, digest])


def log_hash(account: bytes, seq: int, at: int, writer: str, prev: bytes, envelope: bytes) -> bytes:
    return sha256(cbor(["sylo/v1/unlock-log", account, seq, at, writer, prev, envelope]))


KNOWN_ROLES = ("background", "biometric", "passcode")


def key_id(alg: str, public: bytes) -> bytes:
    """The crypto objects spec's rule 12."""
    return sha256(cbor(["sylo/v1/key-id", alg, public]))


def log_pin_signed(inputs: dict[str, Value]) -> dict[str, Value]:
    """Rule 75: a carried pin counts when `by` is a known key some head of the chain lists and its ES256 signature holds; `current` when the last
    head still lists that key as a known key, and `device` the device whose key it is in the latest head listing it, which rule 73 shows."""
    pin, heads = inputs["pin"], inputs["heads"]
    known: dict[bytes, tuple[bytes, bytes]] = {}
    for head in heads:
        for device in head["devices"]:
            for key in device["keys"]:
                if key["role"] in KNOWN_ROLES and key["alg"] == "es256":
                    known[key_id("es256", key["pk"])] = (key["pk"], device["id"])
    public, device_id = known.get(pin["by"], (None, None))
    message = log_pin_input(inputs["account"], pin["seq"], pin["hash"])
    signed = public is not None and es256_verify(public, message, pin["sig"])
    last = {key_id("es256", key["pk"]) for device in heads[-1]["devices"] for key in device["keys"] if key["role"] in KNOWN_ROLES and key["alg"] == "es256"}
    return {"signed": signed, "current": signed and pin["by"] in last, "device": device_id if signed else None}


def verify_log(inputs: dict[str, Value]) -> dict[str, Value]:
    account, pin, head = inputs["account"], inputs.get("pin"), inputs.get("head")
    furthest = max([kept["seq"] for kept in inputs["kept"]] + ([pin["seq"]] if pin is not None else []), default=None)
    if furthest is not None:
        require(head is not None and head["seq"] >= furthest, "log_stale", "the log ends before the log pin or a kept entry")
    if pin is not None:
        require(head["seq"] != pin["seq"] or head["hash"] == pin["hash"], "log_fork", "the head at the log pin differs")
    last_seq, last_hash = (pin["seq"], pin["hash"]) if pin is not None else (0, None)
    known = {kept["seq"]: kept["hash"] for kept in inputs["kept"]}
    if pin is not None:
        known[pin["seq"]] = pin["hash"]
    for index, entry in enumerate(inputs["entries"]):
        require(entry["seq"] == last_seq + 1, "log_broken", "seq doesn't follow")
        require((entry["seq"] == 1) == (entry["prev"] is None), "log_broken", "prev present exactly after seq 1")
        if entry["prev"] is not None:
            first_after_pin = index == 0 and pin is not None
            require(entry["prev"] == last_hash, "log_fork" if first_after_pin else "log_broken", "prev isn't the previous hash")
        carried = entry.get("pin")
        # Rule 73: the person may set aside, on this device, the pins a key signs once the last head no longer lists it; never another key's.
        signer = entry.get("pin_signer")
        dismissed = signer is not None and not signer["current"] and any(same(signer["by"], d) for d in inputs.get("dismissed", []))
        if carried is not None and entry.get("pin_signed") and not dismissed:
            require(carried["seq"] < entry["seq"], "log_broken", "a carried log pin at or past its own entry")
            require(known.get(carried["seq"], carried["hash"]) == carried["hash"], "log_fork", "a carried log pin disagrees")
        last_seq = entry["seq"]
        last_hash = log_hash(account, entry["seq"], entry["at"], entry["writer"], entry["prev"] or b"", entry["envelope"])
        require(known.get(last_seq, last_hash) == last_hash, "log_fork", "an entry the device kept, served with another hash")
        known[last_seq] = last_hash
    if inputs["entries"]:
        require(head is not None and last_seq <= head["seq"], "log_broken", "entries past the head, or no head")
        require(last_seq != head["seq"] or last_hash == head["hash"], "log_broken", "the head isn't the last entry")
        return {"pin": {"seq": last_seq, "hash": last_hash}}
    return {"pin": pin}


# A pairing's states and times (rules 127 to 137), added in 1.6.

PAIRING_EXP_MIN, PAIRING_EXP_MAX = 30000, 90000
PAIRING_APPROVAL, PAIRING_CLAIM = 300000, 120000


def pairing_gone(pairing: dict[str, Value], now: int) -> bool:
    """Rule 128: unapproved 300000 ms after it was made, approved 120000 ms after its approval, a pairing is deleted."""
    approved = pairing.get("approved")
    return now - pairing["made"] >= PAIRING_APPROVAL if approved is None else now - approved >= PAIRING_CLAIM


def pairing_step(inputs: dict[str, Value]) -> dict[str, Value]:
    route, caller, pairing, now = inputs["route"], inputs["caller"], inputs["pairing"], inputs["now"]
    if route == "post_pairing":
        require(PAIRING_EXP_MIN <= inputs["exp"] - now <= PAIRING_EXP_MAX, "stale_request", "exp not 30 to 90 seconds ahead")
        require(pairing is None, "pairing_taken", "the id was taken")
        return {"state": "open", "answered": False}
    held = None if pairing is None or pairing_gone(pairing, now) else pairing

    def left(state: str, answered: bool = False) -> dict[str, Value]:
        return {"state": state, "answered": answered}

    if route == "find_pairing":
        require(held is not None and held["state"] == "open" and now <= held["exp"], "pairing_not_found", "no code that works")
        side = "approver" if caller == "app" else "joiner"
        require(held["initiator"] != side, "wrong_role", "the caller is on the initiator's side")
        return left(held["state"])
    if route == "post_answer":
        require(held is not None and now <= held["exp"], "pairing_not_found", "none, or its code's time passed")
        require(held["initiator"] == "joiner", "wrong_role", "an approver made it")
        if held["state"] != "open":
            require(held["user"] == "same" and inputs["same"], "pairing_taken", "another responder")
            return left(held["state"], True)
        return left("answered")
    if route == "post_offer":
        require(held is not None, "pairing_not_found", "none")
        if held["initiator"] == "joiner":
            require(held["ticket"] == "same", "pairing_not_found", "another ticket")
            require(not inputs["share"], "invalid_request", "a share on a joiner's own pairing")
            require(held["state"] != "open", "wrong_state", "the approver hasn't answered")
            if held["state"] == "offered" and inputs["same"]:
                return left("offered", True)
            require(held["state"] == "answered", "pairing_taken", "not answered")
            return left("offered")
        require(inputs["share"], "invalid_request", "no share for an approver's pairing")
        require(now <= held["exp"], "pairing_not_found", "its code's time passed")
        if held["state"] != "open":
            require(held["state"] == "offered" and inputs["same"], "pairing_taken", "another responder")
            return left("offered", True)
        return left("offered")
    if route == "poll_pairing":
        require(held is not None and held["ticket"] == "same", "pairing_not_found", "none, or another ticket")
        if held["state"] == "approved":
            return left("claimed")
        return left(held["state"], held["state"] == "claimed")
    if route == "get_pairing":
        require(held is not None and held["user"] == "same", "pairing_not_found", "none, or another user's")
        return left(held["state"])
    if route == "post_approval":
        require(held is not None and held["user"] == "same", "pairing_not_found", "none, another user's, or past its time")
        if held["state"] == "approved" and inputs["same"]:
            return left("approved", True)
        require(held["state"] == "offered", "wrong_state", "not offered")
        require(inputs["kind"] == ("device" if held["kind"] == "device" else "grant"), "invalid_request", "not the member the kind needs")
        return left("approved")
    assert route == "delete_pairing", route
    require(held is not None and held["user"] == "same", "pairing_not_found", "none, or another user's")
    return left("declined", held["state"] == "declined")


# Cases.


class Cases:
    def __init__(self) -> None:
        self.cases: list[dict[str, Value]] = []
        self.ids: set[str] = set()

    def add(
        self,
        case_id: str,
        description: str,
        operation: str,
        inputs: dict[str, Value],
        run: Callable[[], Value],
        error: str | None,
        because: str | None = None,
    ) -> None:
        assert case_id not in self.ids, case_id
        self.ids.add(case_id)
        case: dict[str, Value] = {"id": case_id, "description": description, "operation": operation, "inputs": vector(inputs)}
        try:
            outputs = run()
        except Refused as refusal:
            assert error == refusal.code, f"{case_id}: refused {refusal}, expected {error}"
            assert because is None or because in refusal.why, f"{case_id}: refused because {refusal.why}, expected {because}"
            case["error"] = error
        else:
            assert error is None, f"{case_id}: accepted, expected {error}"
            case["expected"] = vector(outputs)
        self.cases.append(case)


def vector(value: Value) -> Value:
    if value is NULL:
        return None
    if isinstance(value, bytes):
        return {"hex": value.hex()}
    if isinstance(value, dict):
        return {key: vector(item) for key, item in value.items()}
    if isinstance(value, list):
        return [vector(item) for item in value]
    return value


def label(text: str, size: int = 32) -> bytes:
    """Fixed bytes named by a text: SHA-256 of it, then of it with a counter, for as many bytes as asked."""
    blocks = [sha256(f"backend-api {text}".encode())]
    while len(blocks) * 32 < size:
        blocks.append(sha256(f"backend-api {text} {len(blocks)}".encode()))
    return b"".join(blocks)[:size]


KEY_1 = bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
KEY_2 = bytes.fromhex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb")
KEYS = {"edge-1": ed25519_public(KEY_1), "edge-2": ed25519_public(KEY_2)}
NOW = 1790000000000
ENV = "staging"
INTENT_ID = b64u(label("intent"))
ACCOUNT = b64u(label("account ana"))
OTHER_ACCOUNT = b64u(label("account ben"))
ROUTINE = "routine:" + b64u(label("routine", 16))
OTHER_ROUTINE = "routine:" + b64u(label("other routine", 16))
IDEM = b64u(label("delete", 16))
REWRAP_BODY = {"id": b64u(label("rewrap", 16)), "header": b64u(b"header")}
CHANGESET_BODY = (
    '{"id":"' + b64u(label("changeset", 16)) + '","changes":[{"op":"put","scope":"core","kind":"memory","id":"m1","version":3,"envelope":"'
    + b64u(b"sealed")
    + '"}]}'
).encode()


def string_cases(cases: Cases) -> None:
    examples = [
        ("string-get-no-intent", "A GET with no intent and no body: an empty seventh line, the digest of no bytes", "GET", "/v1/bundle", "", b""),
        ("string-get-query", "A GET whose target has a query, signed as sent", "GET", "/v1/records/core/memory?after=m1&limit=10", INTENT_ID, b""),
        ("string-get-query-unsorted", "A query whose members aren't in order, signed as sent, never sorted", "GET",
         "/v1/records/core/memory?limit=10&after=m1", INTENT_ID, b""),
        ("string-post-intent-body", "A POST with an intent and a JSON body", "POST", "/v1/changesets", INTENT_ID, CHANGESET_BODY),
        ("string-put-bytes", "A PUT whose body is a blob's bytes", "PUT", "/v1/blobs/b1", INTENT_ID, bytes(range(256))),
        ("string-get-routine-scope", "A target holding a colon, in a routine's scope", "GET", f"/v1/records/{ROUTINE}/state/s1", INTENT_ID, b""),
        ("string-delete", "A DELETE with no body, its idempotency key in the query", "DELETE", f"/v1/blobs/b1?idem={IDEM}", INTENT_ID, b""),
    ]
    for case_id, description, method, target, intent, body in examples:
        fields = {"env": ENV, "key": "edge-1", "method": method, "target": target, "account": ACCOUNT, "intent": intent}
        fields |= {"time": str(NOW), "nonce": b64u(label(case_id, 16)), "body": body}
        cases.add(case_id, description, "service_string", fields, lambda f=fields: {"string": service_string(**f)}, None)
    fields = {"env": "production", "key": "k", "method": "GET", "target": "/v1/devices", "account": "A" * 43, "intent": "", "time": "0"}
    fields["nonce"] = "A" * 22
    fields |= {"body": b""}
    cases.add("string-time-zero", "Time 0 is written 0, and the environment is the first line after the version", "service_string", fields,
              lambda: {"string": service_string(**fields)}, None)
    preview = {**fields, "env": "preview"}
    cases.add("string-preview", "The preview environment's name, as the second line", "service_string", preview,
              lambda: {"string": service_string(**preview)}, None)


def request(
    method: str,
    target: str,
    body: bytes,
    intent: str | None,
    /,
    key: str = "edge-1",
    secret: bytes = KEY_1,
    signed_env: str = ENV,
    **changes: Value,
) -> dict[str, Value]:
    """A service request signed as the edge signs it, then changed by `changes`: header values (lists), or env, method, target, body, now, seen."""
    nonce = b64u(label(f"{method} {target} {intent}", 16))
    fields = {"env": signed_env, "key": key, "method": method, "target": target, "account": ACCOUNT, "intent": intent or "", "time": str(NOW)}
    fields["nonce"] = nonce
    fields["body"] = body
    signature = b64u(sign_request(secret, fields))
    headers = {"sylo-key": [key], "sylo-account": [ACCOUNT], "sylo-time": [str(NOW)], "sylo-nonce": [nonce], "sylo-signature": [signature]}
    if intent is not None:
        headers["sylo-intent"] = [intent]
    inputs = {"env": signed_env, "keys": KEYS, "now": NOW, "seen": [], "method": method, "target": target, "headers": headers, "body": body}
    for name, value in changes.items():
        header = name.replace("_", "-")
        if header.startswith("sylo-"):
            if value is None:
                headers.pop(header, None)
            else:
                headers[header] = value
        else:
            inputs[name] = value
    return inputs


def sign_cases(cases: Cases) -> None:
    for case_id, key, secret, method, target, intent, body in [
        ("sign-get", "edge-1", KEY_1, "GET", "/v1/bundle", "", b""),
        ("sign-post", "edge-1", KEY_1, "POST", "/v1/changesets", INTENT_ID, CHANGESET_BODY),
        ("sign-second-key", "edge-2", KEY_2, "GET", "/v1/records/core/memory/m1", INTENT_ID, b""),
        ("sign-query", "edge-1", KEY_1, "GET", "/v1/records/core/memory?after=m1&limit=10", INTENT_ID, b""),
        ("sign-binary-body", "edge-1", KEY_1, "PUT", "/v1/blobs/b1", INTENT_ID, bytes(range(255, -1, -1))),
        ("sign-query-unsorted", "edge-1", KEY_1, "GET", "/v1/records/core/memory?limit=10&after=m1", INTENT_ID, b""),
    ]:
        fields = {"env": ENV, "key": key, "method": method, "target": target, "account": ACCOUNT, "intent": intent, "time": str(NOW)}
        fields |= {"nonce": b64u(label(case_id, 16)), "body": body}
        inputs = {"secret": secret, **fields}
        cases.add(case_id, f"Ed25519 over the signed string ({method}, key {key}); signatures are deterministic", "sign_request", inputs,
                  lambda f=fields, s=secret: {"signature": sign_request(s, f)}, None)


def fill_bits(text: str) -> str:
    """The b64u text with its last character's lowest bit set: a fill bit, for every length whose bits don't fill the last character."""
    return text[:-1] + B64_ALPHABET[B64_ALPHABET.index(text[-1]) | 1]


def verify_cases(cases: Cases) -> None:
    def add(case_id: str, description: str, inputs: dict[str, Value], error: str | None = None, because: str | None = None) -> None:
        cases.add(case_id, description, "verify_request", inputs, lambda: verify_request(inputs), error, because)

    get = ("GET", "/v1/bundle", b"", None)
    post = ("POST", "/v1/changesets", CHANGESET_BODY, INTENT_ID)
    add("verify-get", "A signed GET with no intent is accepted, and names its key and user", request(*get))
    add("verify-post-intent", "A signed POST with an intent and a body is accepted, and names the intent", request(*post))
    add("verify-second-key", "A request signed with the second of two known keys is accepted (rotation)", request(*post, key="edge-2", secret=KEY_2))
    add("verify-time-early-edge", "Sylo-Time exactly 60000 ms before now is fresh", request(*get, now=NOW + WINDOW))
    add("verify-time-late-edge", "Sylo-Time exactly 60000 ms after now is fresh", request(*get, now=NOW - WINDOW))
    add("verify-other-nonces-seen", "Nonces seen before don't matter unless one is this request's", request(*get, seen=[b64u(label("other", 16))]))
    add("verify-intent-empty-list", "A Sylo-Intent with no values is no Sylo-Intent", request(*get, sylo_intent=[]))

    for header in SERVICE_HEADERS:
        add(f"verify-missing-{header.removeprefix('sylo-')}", f"{header} missing (rule 15.1)", request(*get, **{header: None}), "service_auth_malformed")
    add("verify-empty-list-account", "A Sylo-Account with no values is missing (rule 15.1)", request(*get, sylo_account=[]), "service_auth_malformed")
    good = request(*post)["headers"]
    for header in (*SERVICE_HEADERS, "sylo-intent"):
        repeated = request(*post, **{header: good[header] * 2})
        add(f"verify-repeated-{header.removeprefix('sylo-')}", f"{header} sent twice, even with the same value (rule 15.1)", repeated,
            "service_auth_malformed")
    malformed = [
        ("verify-key-bad-char", "A key name that isn't id text", {"sylo-key": ["edge.1"]}),
        ("verify-key-name-empty", "An empty key name", {"sylo-key": [""]}),
        ("verify-key-name-long", "A key name of 65 characters", {"sylo-key": ["k" * 65]}),
        ("verify-account-empty", "An empty account", {"sylo-account": [""]}),
        ("verify-account-short", "An account id of 31 bytes", {"sylo-account": [b64u(bytes(31))]}),
        ("verify-account-user-id", "A user id in place of an account id", {"sylo-account": ["u-ana"]}),
        ("verify-account-trailing-newline", "An account followed by a line feed", {"sylo-account": [ACCOUNT + "\n"]}),
        ("verify-account-standard-base64", "An account id in standard base64", {"sylo-account": [base64.b64encode(label("account ana")).decode()]}),
        ("verify-time-leading-zero", "A time with a leading zero", {"sylo-time": ["0" + str(NOW)]}),
        ("verify-time-sign", "A time with a sign", {"sylo-time": ["+" + str(NOW)]}),
        ("verify-time-fraction", "A time with a fraction", {"sylo-time": [str(NOW) + ".0"]}),
        ("verify-time-too-large", "A time past 2^53 - 1", {"sylo-time": ["9007199254740992"]}),
        ("verify-time-trailing-newline", "A time followed by a line feed", {"sylo-time": [str(NOW) + "\n"]}),
        ("verify-nonce-short", "A nonce of 15 bytes", {"sylo-nonce": [b64u(bytes(15))]}),
        ("verify-nonce-non-canonical", "A nonce whose last character carries nonzero fill bits", {"sylo-nonce": ["A" * 21 + "B"]}),
        ("verify-nonce-padded", "A nonce with base64 padding", {"sylo-nonce": [b64u(bytes(16)) + "=="]}),
        ("verify-signature-short", "A signature of 63 bytes", {"sylo-signature": [b64u(bytes(63))]}),
        ("verify-intent-short", "An intent id of 31 bytes", {"sylo-intent": [b64u(bytes(31))]}),
        ("verify-intent-long", "An intent id of 33 bytes", {"sylo-intent": [b64u(bytes(33))]}),
        ("verify-intent-empty-value", "An empty Sylo-Intent value, which is no intent id", {"sylo-intent": [""]}),
        ("verify-account-long", "An account id of 33 bytes", {"sylo-account": [b64u(bytes(33))]}),
        ("verify-nonce-long", "A nonce of 17 bytes", {"sylo-nonce": [b64u(bytes(17))]}),
        ("verify-signature-65-bytes", "A signature of 65 bytes, which a lenient decoder might cut to 64", {"sylo-signature": [b64u(bytes(65))]}),
        ("verify-signature-fill-bits", "A signature whose last character carries nonzero fill bits",
         {"sylo-signature": [fill_bits(good["sylo-signature"][0])]}),
        ("verify-signature-padded", "A signature with base64 padding", {"sylo-signature": [good["sylo-signature"][0] + "=="]}),
        ("verify-intent-standard-base64", "An intent id in standard base64", {"sylo-intent": [base64.b64encode(label("intent")).decode()]}),
        ("verify-account-fill-bits", "An account whose last character carries nonzero fill bits", {"sylo-account": [fill_bits(ACCOUNT)]}),
        ("verify-intent-fill-bits", "An intent id whose last character carries nonzero fill bits", {"sylo-intent": [fill_bits(INTENT_ID)]}),
    ]
    for case_id, description, change in malformed:
        add(case_id, f"{description} (rule 15.1)", request(*post, **change), "service_auth_malformed")

    add("verify-unknown-key", "A key name the backend doesn't know (rule 15.2)", request(*get, key="edge-3", secret=KEY_1), "unknown_service_key")
    add("verify-key-names-other-key", "Signed with one known key, naming the other (rule 15.3)", request(*get, key="edge-2", secret=KEY_1), "bad_signature")
    tampered = [
        ("env", "the environment: a staging signature at production", {"env": "production"}),
        ("method", "the method", {"method": "PUT"}),
        ("target", "the target", {"target": "/v1/changes"}),
        ("account", "the account", {"sylo-account": [OTHER_ACCOUNT]}),
        ("intent-changed", "the intent", {"sylo-intent": [b64u(label("other intent"))]}),
        ("intent-removed", "the intent, removed", {"sylo-intent": None}),
        ("time", "the time, still within the window", {"sylo-time": [str(NOW + 1)]}),
        ("nonce", "the nonce", {"sylo-nonce": [b64u(label("other nonce", 16))]}),
        ("body", "one byte of the body", {"body": CHANGESET_BODY[:-2] + b"]]"}),
        ("body-empty", "the body, emptied", {"body": b""}),
    ]
    for name, description, change in tampered:
        add(f"verify-tampered-{name}", f"A change to {description} breaks the signature (rule 15.3)", request(*post, **change), "bad_signature")
    add("verify-tampered-intent-added", "An intent added to a request signed without one breaks the signature (rule 15.3)",
        request(*get, sylo_intent=[INTENT_ID]), "bad_signature")
    signature = from_b64u(good["sylo-signature"][0])
    assert signature is not None
    for index, part in ((0, "R"), (40, "S")):
        flipped = signature[:index] + bytes([signature[index] ^ 0x01]) + signature[index + 1 :]
        add(f"verify-signature-flipped-{part.lower()}", f"One bit of the signature's {part} changed (rule 15.3)",
            request(*post, sylo_signature=[b64u(flipped)]), "bad_signature")
    high_s = signature[:32] + (int.from_bytes(signature[32:], "little") + L).to_bytes(32, "little")
    add("verify-signature-s-plus-l", "S + L in place of S, refused since S must be below L (rule 13)", request(*post, sylo_signature=[b64u(high_s)]),
        "bad_signature")
    identity_r = (1).to_bytes(32, "little")
    order_four_r = bytes(32)
    fields = {"env": ENV, "key": "edge-1", "method": post[0], "target": post[1], "account": ACCOUNT, "intent": post[3], "time": str(NOW)}
    fields |= {"nonce": b64u(label(f"{post[0]} {post[1]} {post[3]}", 16)), "body": post[2]}
    message = service_string(**fields).encode("utf-8")
    secret_scalar = _expand(KEY_1)[0]
    k = int.from_bytes(hashlib.sha512(identity_r + KEYS["edge-1"] + message).digest(), "little") % L
    s_value = k * secret_scalar % L
    point_a = _decompress(KEYS["edge-1"])
    assert point_a is not None and _equal(_mul(s_value, G), _add(IDENTITY, _mul(k, point_a))), "the equation must hold for this case to pin the check"
    add("verify-signature-identity-r", "R the identity point (y = 1), of order 1, with S = k a, so the cofactorless equation holds: refused (rule 13)",
        request(*post, sylo_signature=[b64u(identity_r + s_value.to_bytes(32, "little"))]), "bad_signature")
    small_key = {**KEYS, "edge-1": identity_r}
    forged_s = 12345
    forged = _compress(_mul(forged_s, G)) + forged_s.to_bytes(32, "little")
    add("verify-key-small-order", "A service key of small order (the identity), with which [S]B = R holds for any message: refused (rule 13)",
        request(*get, keys=small_key, sylo_signature=[b64u(forged)]), "bad_signature")
    add("verify-one-key", "A backend that knows one service key", request(*get, keys={"edge-1": KEYS["edge-1"]}))
    add("verify-env-local", "A request signed and checked in the local environment", request(*get, signed_env="local"))
    add("verify-env-preview-at-local", "A preview signature checked at local (rule 15.3)", request(*get, signed_env="preview", env="local"),
        "bad_signature")
    small = _small_order_points()
    four_k = int.from_bytes(hashlib.sha512(order_four_r + KEYS["edge-1"] + message).digest(), "little") % L
    four_sig = order_four_r + (four_k * secret_scalar % L).to_bytes(32, "little")
    assert cofactored(KEYS["edge-1"], message, four_sig) and not cofactorless(KEYS["edge-1"], message, four_sig)
    add("verify-signature-order-four-r", "R of order 4 with S = k a: the cofactored equation holds, the cofactorless one and the R check refuse (rule 13)",
        request(*post, sylo_signature=[b64u(four_sig)]), "bad_signature")
    r_scalar = int.from_bytes(sha256(b"backend-api mixed r"), "little") % L
    mixed_r = _compress(_add(_mul(r_scalar, G), _point(small[8])))
    mixed_k = int.from_bytes(hashlib.sha512(mixed_r + KEYS["edge-1"] + message).digest(), "little") % L
    mixed_sig = mixed_r + ((r_scalar + mixed_k * secret_scalar) % L).to_bytes(32, "little")
    assert _decompress(mixed_r) is not None and cofactored(KEYS["edge-1"], message, mixed_sig) and not cofactorless(KEYS["edge-1"], message, mixed_sig)
    add("verify-signature-mixed-order-r", "R = rB plus a point of order 8: only the cofactored equation holds, so rule 13's cofactorless check refuses it",
        request(*post, sylo_signature=[b64u(mixed_sig)]), "bad_signature")
    get_fields = {"env": ENV, "key": "edge-1", "method": get[0], "target": get[1], "account": ACCOUNT, "intent": "", "time": str(NOW)}
    get_fields |= {"nonce": b64u(label(f"{get[0]} {get[1]} {get[3]}", 16)), "body": get[2]}
    get_message = service_string(**get_fields).encode("utf-8")
    for order in (2, 4, 8):
        key = small[order]
        s = 1
        while True:
            candidate = _compress(_mul(s, G)) + s.to_bytes(32, "little")
            k = int.from_bytes(hashlib.sha512(candidate[:32] + key + get_message).digest(), "little") % L
            if k % order == 0:
                break
            s += 1
        assert cofactorless(key, get_message, candidate)
        add(f"verify-key-order-{order}",
            f"A service key of order {order}, with a signature whose k is a multiple of {order}, so [S]B = R + [k]A holds: refused (rule 13)",
            request(*get, keys={**KEYS, "edge-1": key}, sylo_signature=[b64u(candidate)]), "bad_signature")

    query = ("GET", "/v1/records/core/memory?after=m1&limit=10", b"", INTENT_ID)
    add("verify-query", "A signed target with a query is accepted", request(*query))
    unsorted = ("GET", "/v1/records/core/memory?limit=10&after=m1", b"", INTENT_ID)
    add("verify-query-unsorted", "A query whose members aren't in order is verified as sent, never sorted", request(*unsorted))
    add("verify-tampered-query", "A change to the query breaks the signature (rule 15.3)", request(*query, target="/v1/records/core/memory?after=m2&limit=10"),
        "bad_signature")
    binary = ("PUT", "/v1/blobs/b1", bytes(range(255, -1, -1)), INTENT_ID)
    add("verify-binary-body", "A body that isn't UTF-8 is hashed as bytes, and accepted", request(*binary))

    def message_of(inputs: dict[str, Value]) -> bytes:
        h = inputs["headers"]
        return service_string(inputs["env"], h["sylo-key"][0], inputs["method"], inputs["target"], h["sylo-account"][0],
                              (h.get("sylo-intent") or [""])[0], h["sylo-time"][0], h["sylo-nonce"][0], inputs["body"]).encode("utf-8")

    def k_of(r_bytes: bytes, public: bytes, msg: bytes, reduce: bool = True) -> int:
        k = int.from_bytes(hashlib.sha512(r_bytes + public + msg).digest(), "little")
        return k % L if reduce else k

    t8 = _point(small[8])
    x_scalar = int.from_bytes(sha256(b"backend-api mixed key"), "little") % L
    mixed_key = _compress(_add(_mul(x_scalar, G), t8))
    assert _decompress(mixed_key) is not None
    base = request(*get, keys={**KEYS, "edge-1": mixed_key})

    def renonced(attempt: int) -> dict[str, Value]:
        return {**base, "headers": {**base["headers"], "sylo-nonce": [b64u(label(f"mixed key {attempt}", 16))]}}

    found = None
    for attempt in range(4096):
        trial = renonced(attempt)
        msg = message_of(trial)
        for j in (1, 3, 5, 7):
            r_bytes = _compress(_mul(j, t8))
            k = k_of(r_bytes, mixed_key, msg)
            if (j + k) % 8 == 0:
                found = (trial, r_bytes, k)
                break
        if found:
            break
    assert found is not None
    trial, r_bytes, k = found
    small_r_sig = r_bytes + (k * x_scalar % L).to_bytes(32, "little")
    assert cofactorless(mixed_key, message_of(trial), small_r_sig) and _decompress(r_bytes) is None and _order(_point(r_bytes)) == 8
    add("verify-signature-order-eight-r", "A key of mixed order, and R of order 8 with S = k x: the cofactorless equation holds; only the R check refuses",
        {**trial, "headers": {**trial["headers"], "sylo-signature": [b64u(small_r_sig)]}}, "bad_signature")

    found = None
    r_scalar = int.from_bytes(sha256(b"backend-api mixed key r"), "little") % L
    for attempt in range(4096, 8192):
        trial = renonced(attempt)
        msg = message_of(trial)
        for j in range(8):
            r_bytes = _compress(_add(_mul(r_scalar, G), _mul(j, t8)))
            k = k_of(r_bytes, mixed_key, msg)
            full_k = k_of(r_bytes, mixed_key, msg, reduce=False)
            if (j + k) % 8 == 0 and (full_k // L) % 8 != 0:
                found = (trial, r_bytes, k, full_k)
                break
        if found:
            break
    assert found is not None
    trial, r_bytes, k, full_k = found
    reduced_sig = r_bytes + ((r_scalar + k * x_scalar) % L).to_bytes(32, "little")
    s_value = int.from_bytes(reduced_sig[32:], "little")
    assert cofactorless(mixed_key, message_of(trial), reduced_sig)
    assert not _equal(_mul(s_value, G), _add(_point(r_bytes), _mul(full_k, _point(mixed_key)))), "unreduced k must give another answer"
    add("verify-k-reduced", "A key of mixed order: the signature holds with k reduced mod L, and not with k unreduced (rule 13)",
        {**trial, "headers": {**trial["headers"], "sylo-signature": [b64u(reduced_sig)]}})

    negative_zero = bytes([1]) + bytes(30) + bytes([0x80])
    above_p = (P + 1).to_bytes(32, "little")
    lenient_sig = _compress(_mul(777, G)) + (777).to_bytes(32, "little")
    for name, key_bytes, what in (("negative-zero", negative_zero, "the identity with its sign bit set"),
                                  ("y-above-p", above_p, "the identity with y written as p + 1")):
        assert _decompress(key_bytes) is None and cofactorless(key_bytes, message_of(request(*get)), lenient_sig)
        add(f"verify-key-{name}", f"A service key that is {what}, a non-canonical encoding a lenient decoder takes, with R = [777]B and S = 777 (rule 13)",
            request(*get, keys={**KEYS, "edge-1": key_bytes}, sylo_signature=[b64u(lenient_sig)]), "bad_signature")
    for name, r_bytes, what in (("negative-zero", negative_zero, "with its sign bit set"), ("y-above-p", above_p, "with y written as p + 1")):
        lenient_r = r_bytes + (k_of(r_bytes, KEYS["edge-1"], message) * secret_scalar % L).to_bytes(32, "little")
        assert _decompress(r_bytes) is None and cofactorless(KEYS["edge-1"], message, lenient_r)
        add(f"verify-signature-r-{name}", f"R the identity {what}, a non-canonical encoding, with S = k a: refused (rule 13)",
            request(*post, sylo_signature=[b64u(lenient_r)]), "bad_signature")

    add("verify-stale-early", "Sylo-Time 60001 ms before now (rule 15.4)", request(*get, now=NOW + WINDOW + 1), "stale_request")
    add("verify-stale-late", "Sylo-Time 60001 ms after now (rule 15.4)", request(*get, now=NOW - WINDOW - 1), "stale_request")
    replay = request(*post)
    replay["seen"] = [replay["headers"]["sylo-nonce"][0]]
    add("verify-replayed", "The nonce was accepted before (rule 15.5)", replay, "replayed_request")

    order = request(*post, key="edge-3", sylo_account=["u.ana"])
    add("verify-order-malformed-before-key", "A malformed account and an unknown key: the format is checked first", order, "service_auth_malformed",
        "account")
    order = request(*get, key="edge-3", now=NOW + 10 * WINDOW)
    add("verify-order-key-before-time", "An unknown key on a stale request: the key is checked before the time", order, "unknown_service_key")
    order = request(*get, now=NOW + 10 * WINDOW, method="DELETE")
    add("verify-order-signature-before-time", "A bad signature on a stale request: the signature is checked before the time", order, "bad_signature")
    order = request(*get, now=NOW + 10 * WINDOW)
    order["seen"] = [order["headers"]["sylo-nonce"][0]]
    add("verify-order-time-before-nonce", "A stale request whose nonce was seen: freshness is checked before the nonce", order, "stale_request")


def json_text(value: Value) -> str:
    return json.dumps(value, separators=(",", ":"))


def decode_cases(cases: Cases) -> None:
    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    head = b64u(b"head bytes")
    device = b64u(label("device", 16))
    change = {"op": "put", "scope": "core", "kind": "memory", "id": "m1", "version": 1, "envelope": b64u(b"sealed")}
    rewrap = {"op": "rewrap", "scope": "core", "kind": "memory", "id": "m2", "version": 4, "header": b64u(b"header")}
    changeset = {"id": b64u(label("changeset", 16)), "changes": [change]}
    log_body = {"id": b64u(label("entry", 16)), "envelope": b64u(b"entry")}
    cancel_body = {"cancel": b64u(b"signed cancel statement")}
    ark_wrap_body = {"wrap": b64u(b"ark wrap envelope")}
    service, app = "signature", "bearer"
    activation = {"activation": b64u(label("activation key", 105)), "activation_request": b64u(label("activation request", 260))}
    receipt = b64u(label("receipt", 400))
    proof = b64u(label("request proof", 250))

    def needed(credentials: str, method: str, target: str, extra: dict[str, Value]) -> dict[str, Value]:
        """The headers a case needs to be accepted: an activation under an intent (rule 82), a proof for an app write (rule 85)."""
        out = dict(extra)
        if "intent" in extra:
            out |= activation
        segments = target.partition("?")[0].strip("/").split("/")
        routes = [r for r in ROUTES if r.server == "backend" and r.method == method and len(r.segments) == len(segments)]
        if credentials == app and any(r.proof and matches(r.segments, segments) for r in routes):
            out["proof"] = proof
        return out

    accepted = [
        ("decode-get-bundle", service, "GET", "/v1/bundle?from=3&limit=100", {}),
        ("decode-get-bundle-app", app, "GET", "/v1/bundle?from=4294967295", {}),
        ("decode-post-bundle-head", app, "POST", "/v1/bundle", {"body": json_text({"head": head})}),
        ("decode-post-bundle-head-wrap", app, "POST", "/v1/bundle", {"body": json_text({"head": head, **ark_wrap_body})}),
        ("decode-put-device", app, "PUT", f"/v1/devices/{device}", {"body": json_text({"platform": "terminal"})}),
        ("decode-put-device-linux", app, "PUT", f"/v1/devices/{device}", {"body": json_text({"platform": "linux"})}),
        ("decode-get-devices", app, "GET", "/v1/devices", {}),
        ("decode-delete-device", app, "DELETE", f"/v1/devices/{device}", {}),
        ("decode-post-intent", service, "POST", "/v1/intents", {"body": json_text({"intent": b64u(b"signed intent")})}),
        ("decode-post-changeset", service, "POST", "/v1/changesets", {"intent": INTENT_ID, "body": json_text(changeset)}),
        ("decode-post-changeset-app", app, "POST", "/v1/changesets", {"body": json_text(changeset)}),
        ("decode-get-record", service, "GET", f"/v1/records/{ROUTINE}/state/s_1", {"intent": INTENT_ID}),
        ("decode-get-record-app", app, "GET", f"/v1/records/core/{'k' * 32}/{'i' * 64}", {}),
        ("decode-list-records", service, "GET", "/v1/records/conversation/message?after=m-9&limit=100", {"intent": INTENT_ID}),
        ("decode-list-records-app", app, "GET", "/v1/records/vault/login", {}),
        ("decode-get-changes", service, "GET", "/v1/changes?limit=1000&after=9007199254740991", {"intent": INTENT_ID}),
        ("decode-get-changes-app", app, "GET", "/v1/changes?after=0", {}),
        ("decode-get-epochs", app, "GET", "/v1/epochs", {}),
        ("decode-get-usage", service, "GET", "/v1/usage", {"intent": INTENT_ID}),
        ("decode-get-usage-app", app, "GET", "/v1/usage", {}),
        ("decode-get-plan", service, "GET", "/v1/plan", {}),
        ("decode-put-storage-room", service, "PUT", "/v1/usage/room", {"body": json_text({"extra": 3000000000})}),
        ("decode-put-storage-room-test-limit", service, "PUT", "/v1/usage/room", {"body": json_text({"extra": 0, "test_limit": 1000000})}),
        ("decode-put-storage-room-clear-limit", service, "PUT", "/v1/usage/room", {"body": json_text({"extra": 0, "test_limit": None})}),
        ("decode-put-storage-room-docs-blobs", service, "PUT", "/v1/usage/room", {"body": json_text({"extra": 0, "docs": "blobs"})}),
        ("decode-put-storage-room-docs-object", service, "PUT", "/v1/usage/room", {"body": json_text({"extra": 0, "docs": "object"})}),
        ("decode-put-blob", service, "PUT", "/v1/blobs/b1", {"intent": INTENT_ID}),
        ("decode-put-blob-app", app, "PUT", "/v1/blobs/b1", {}),
        ("decode-get-blob", service, "GET", "/v1/blobs/b1", {"intent": INTENT_ID}),
        ("decode-get-blob-app", app, "GET", "/v1/blobs/b1", {}),
        ("decode-rewrap-blob", service, "POST", "/v1/blobs/b1/rewrap", {"intent": INTENT_ID, "body": json_text(REWRAP_BODY)}),
        ("decode-rewrap-blob-app", app, "POST", "/v1/blobs/b1/rewrap", {"body": json_text(REWRAP_BODY)}),
        ("decode-delete-blob", service, "DELETE", f"/v1/blobs/b1?idem={IDEM}", {"intent": INTENT_ID}),
        ("decode-delete-blob-app", app, "DELETE", f"/v1/blobs/b1?idem={IDEM}", {}),
        ("decode-post-unlock-log", service, "POST", "/v1/unlock-log", {"intent": INTENT_ID, "body": json_text(log_body)}),
        ("decode-post-unlock-log-app", app, "POST", "/v1/unlock-log", {"body": json_text(log_body)}),
        ("decode-get-unlock-log", app, "GET", "/v1/unlock-log?after=0&limit=100", {}),
        ("decode-post-cancel", service, "POST", "/v1/cancels", {"body": json_text(cancel_body)}),
        ("decode-post-cancel-app", app, "POST", "/v1/cancels", {"body": json_text(cancel_body)}),
        ("decode-put-ark-wrap", app, "PUT", "/v1/ark-wrap", {"body": json_text(ark_wrap_body)}),
        ("decode-get-ark-wrap", app, "GET", "/v1/ark-wrap", {}),
    ]
    for case_id, credentials, method, target, extra in accepted:
        caller = CALLERS[credentials]
        add(case_id, f"{method} {target.split('?')[0]} from a {caller} caller is accepted", credentials=credentials, method=method, target=target,
            **needed(credentials, method, target, extra))

    add("decode-changeset-every-op", "A changeset with a put, a delete and a re-wrap: each change has exactly its own members", credentials=app,
        method="POST", target="/v1/changesets", proof=proof,
        body=json_text({"id": changeset["id"], "changes": [change, {"op": "delete", "scope": "core", "kind": "memory", "id": "m3", "version": 4}, rewrap]}))
    add("decode-same-id-two-scopes", "The same kind and id in two scopes are two records", credentials=app, method="POST", target="/v1/changesets",
        proof=proof, body=json_text({"id": changeset["id"], "changes": [change, {**change, "scope": "files"}]}))
    add("decode-changeset-100-changes", "A changeset of 100 changes is accepted", credentials=app, method="POST", target="/v1/changesets",
        proof=proof, body=json_text({**changeset, "changes": [{**change, "id": f"m{i}"} for i in range(100)]}))
    add("decode-body-whitespace", "Whitespace around and inside a JSON body is allowed", credentials=app, method="PUT", target=f"/v1/devices/{device}",
        body=' {\n "platform" : "ios" }\n', proof=proof)

    def at_limit(route_body: str, limit: int) -> int:
        return limit - len(route_body)

    limits = [
        ("post-intent", service, "POST", "/v1/intents", json_text({"intent": b64u(b"signed intent")}), 16384, {}),
        ("put-device", app, "PUT", f"/v1/devices/{device}", json_text({"platform": "ios"}), 1024, {}),
        ("post-bundle-head", app, "POST", "/v1/bundle", json_text({"head": head}), 3145728, {}),
        ("post-changeset", service, "POST", "/v1/changesets", json_text(changeset), 6291456, {"intent": INTENT_ID}),
        ("post-unlock-log", service, "POST", "/v1/unlock-log", json_text(log_body), 131072, {"intent": INTENT_ID}),
        ("rewrap-blob", app, "POST", "/v1/blobs/b1/rewrap", json_text(REWRAP_BODY), 8192, {}),
        ("put-blob", app, "PUT", "/v1/blobs/b1", "", 67108864, {}),
        ("post-cancel", service, "POST", "/v1/cancels", json_text(cancel_body), 4096, {}),
        ("put-ark-wrap", app, "PUT", "/v1/ark-wrap", json_text(ark_wrap_body), 16384, {}),
    ]
    for name, credentials, method, target, text, limit, extra in limits:
        add(f"decode-{name}-body-at-limit", f"A {name.replace('-', ' ')} body of exactly {limit} bytes is accepted (rule 10.3)", credentials=credentials,
            method=method, target=target, body=text, pad=at_limit(text, limit), **needed(credentials, method, target, extra))
        add(f"decode-{name}-body-over-limit", f"A {name.replace('-', ' ')} body of {limit + 1} bytes (rule 10.3)", "too_large", credentials=credentials,
            method=method, target=target, body=text, pad=at_limit(text, limit) + 1, **extra)
    add("decode-device-body-over-limit-utf8", "A body over 1024 bytes for put_device, measured in UTF-8 bytes, not characters (rule 10.3)", "too_large",
        credentials=app, method="PUT", target=f"/v1/devices/{device}", body='{"platform":"\u00e9' + "\u00e9" * 511 + '"}')
    add("decode-body-on-get", "A GET with a body: its limit is 0 (rule 10.3)", "too_large", credentials=app, method="GET", target="/v1/devices",
        body="{}")

    members = [
        ("head", app, "POST", "/v1/bundle", {"head": "$zeros"}, 2097152),
        ("intent", service, "POST", "/v1/intents", {"intent": "$zeros"}, 4096),
        ("log-envelope", app, "POST", "/v1/unlock-log", {"id": log_body["id"], "envelope": "$zeros"}, 65536),
        ("change-envelope", app, "POST", "/v1/changesets", {**changeset, "changes": [{**change, "envelope": "$zeros"}]}, 1048576),
        ("change-header", app, "POST", "/v1/changesets", {**changeset, "changes": [{**rewrap, "header": "$zeros"}]}, 4096),
        ("rewrap-header", app, "POST", "/v1/blobs/b1/rewrap", {**REWRAP_BODY, "header": "$zeros"}, 4096),
        ("cancel", app, "POST", "/v1/cancels", {"cancel": "$zeros"}, 2048),
        ("ark-wrap", app, "PUT", "/v1/ark-wrap", {"wrap": "$zeros"}, 8192),
        ("head-wrap", app, "POST", "/v1/bundle", {"head": head, "wrap": "$zeros"}, 8192),
    ]
    for name, credentials, method, target, template, size in members:
        text = json_text(template)
        headers = needed(credentials, method, target, {})
        add(f"decode-member-{name}-at-limit", f"A {name.replace('-', ' ')} of {size} bytes is accepted", credentials=credentials, method=method,
            target=target, body=text, zeros=size, **headers)
        add(f"decode-member-{name}-over-limit", f"A {name.replace('-', ' ')} of {size + 1} bytes (rule 10.9)", "invalid_request",
            credentials=credentials, method=method, target=target, body=text, zeros=size + 1, **headers)
    four = {**changeset, "changes": [{**change, "id": f"m{i}", "envelope": "$zeros"} for i in range(4)]}
    add("decode-changeset-total-at-limit", "Four envelopes of 1048576 bytes: 4194304 in all, accepted (rule 37)", credentials=app, method="POST",
        target="/v1/changesets", body=json_text(four), zeros=1048576, proof=proof)
    five = {**changeset, "changes": [{**change, "id": f"m{i}", "envelope": "$zeros"} for i in range(5)]}
    add("decode-changeset-total-over-limit", "Five envelopes of 838861 bytes: 4194305 in all (rule 37)", "invalid_request", "over 4 MiB",
        credentials=app, method="POST", target="/v1/changesets", body=json_text(five), zeros=838861, proof=proof)

    targets = [
        ("percent", "/v1/blobs/b%201", "percent-encoding"),
        ("dot-segment", "/v1/blobs/../bundle", "a dot segment"),
        ("dot-in-id", "/v1/blobs/b.1", "a dot"),
        ("empty-segment", "/v1//bundle", "an empty segment"),
        ("trailing-slash", "/v1/bundle/", "a trailing slash"),
        ("trailing-newline", "/v1/bundle\n", "a trailing line feed"),
        ("query-trailing-newline", "/v1/bundle?limit=1\n", "a line feed after the query"),
        ("empty-query", "/v1/bundle?", "a ? with no query"),
        ("empty-value", "/v1/bundle?limit=", "an empty query value"),
        ("no-equals", "/v1/bundle?limit", "a query member without ="),
        ("two-question-marks", "/v1/bundle?limit=1?from=2", "a second ?"),
        ("fragment", "/v1/bundle#x", "a fragment"),
        ("space", "/v1/bundle ", "a space"),
        ("no-leading-slash", "v1/bundle", "no leading slash"),
        ("non-ascii", "/v1/blobs/b\u00e9", "a character outside ASCII"),
        ("upper-query-name", "/v1/bundle?Limit=1", "a query name with a capital"),
        ("digit-query-name", "/v1/nothing?a1=x", "a query name with a digit, on a path no route has"),
    ]
    for name, target, what in targets:
        add(f"decode-target-{name}", f"A target with {what} (rules 2 and 10.1)", "invalid_request", "not a target", credentials=app, method="GET",
            target=target)
    add("decode-target-digit-query-name-service", "A query name with a digit from a caller the route doesn't take: the target is checked first",
        "invalid_request", "not a target", credentials=service, method="GET", target="/v1/unlock-log?a1=1")

    for name, method, target, what in [
        ("unknown-path", "GET", "/v1/accounts", "a path no route has"),
        ("wrong-method", "PUT", "/v1/bundle", "a method the path doesn't take"),
        ("extra-segment", "GET", "/v1/records/core/memory/m1/v2", "an extra segment"),
        ("short-path", "GET", "/v1/records/core", "too few segments"),
        ("other-major", "GET", "/v2/bundle", "another major version"),
        ("lowercase-method", "get", "/v1/bundle", "a lowercase method"),
        ("rewrap-wrong-method", "PUT", "/v1/blobs/b1/rewrap", "PUT on the re-wrap path"),
        ("ark-wrap-post", "POST", "/v1/ark-wrap", "POST on the recovery wrap's path"),
        ("ark-wraps", "GET", "/v1/ark-wraps", "a path no route has, near the recovery wrap's"),
    ]:
        add(f"decode-not-found-{name}", f"{what[0].upper() + what[1:]} (rule 10.2)", "not_found", credentials=app, method=method, target=target)

    add("decode-credentials-both", "Both a signature and a session token (rule 10.4)", "unauthenticated", credentials="both", method="GET",
        target="/v1/bundle")
    add("decode-credentials-none", "No credentials (rule 10.4)", "unauthenticated", credentials="none", method="GET", target="/v1/bundle")
    for name, credentials, method, target in [
        ("service-posts-head", service, "POST", "/v1/bundle"),
        ("service-puts-device", service, "PUT", f"/v1/devices/{device}"),
        ("service-reads-log", service, "GET", "/v1/unlock-log"),
        ("service-gets-epochs", service, "GET", "/v1/epochs"),
        ("app-posts-intent", app, "POST", "/v1/intents"),
        ("app-puts-storage-room", app, "PUT", "/v1/usage/room"),
        ("service-puts-ark-wrap", service, "PUT", "/v1/ark-wrap"),
        ("service-gets-ark-wrap", service, "GET", "/v1/ark-wrap"),
    ]:
        add(f"decode-caller-{name}", f"The route doesn't take a {CALLERS[credentials]} caller (rule 10.5)", "caller_not_allowed",
            credentials=credentials, method=method, target=target)

    params = [
        ("scope-unknown", "/v1/records/mail/message/m1", "an unknown scope"),
        ("scope-capital", "/v1/records/Core/memory/m1", "a scope in capitals"),
        ("scope-routine-empty", "/v1/records/routine:/state/s1", "a routine scope with no id"),
        ("scope-routine-short", f"/v1/records/routine:{'r' * 21}/state/s1", "a routine id of 21 characters"),
        ("scope-routine-long", f"/v1/records/routine:{'r' * 23}/state/s1", "a routine id of 23 characters"),
        ("scope-routine-colon", f"/v1/records/routine:{'r' * 10}:{'r' * 11}/state/s1", "a routine id with a colon"),
        ("kind-underscore", "/v1/records/core/my_kind/m1", "a kind with an underscore"),
        ("kind-capital", "/v1/records/core/Memory/m1", "a kind in capitals"),
        ("kind-double-hyphen", "/v1/records/core/a--b/m1", "a kind with two hyphens in a row"),
        ("kind-too-long", f"/v1/records/core/{'k' * 33}/m1", "a kind of 33 characters"),
        ("kind-digit-first", "/v1/records/core/1kind/m1", "a kind starting with a digit"),
        ("id-too-long", f"/v1/records/core/memory/{'i' * 65}", "an id of 65 characters"),
        ("id-colon", "/v1/records/core/memory/a:b", "an id with a colon"),
    ]
    for name, target, what in params:
        add(f"decode-param-{name}", f"A path with {what} (rule 10.8)", "invalid_request", "path", credentials=service, method="GET", target=target,
            intent=INTENT_ID)
    add("decode-param-device-short", "A device id of 15 bytes (rule 10.8)", "invalid_request", "path", credentials=app, method="DELETE",
        target=f"/v1/devices/{b64u(bytes(15))}")
    add("decode-param-device-non-canonical", "A device id whose last character carries fill bits (rule 10.8)", "invalid_request", "path",
        credentials=app, method="DELETE", target=f"/v1/devices/{'A' * 21}B")
    add("decode-param-blob-id-scope-like", "A blob id is id text, so a colon is refused (rule 10.8)", "invalid_request", "path", credentials=app,
        method="GET", target="/v1/blobs/routine:r1")

    queries = [
        ("unknown-member", "/v1/bundle?after=1", "a member the route doesn't list"),
        ("repeated-member", "/v1/bundle?limit=1&limit=2", "a member twice"),
        ("limit-zero", "/v1/bundle?limit=0", "limit 0"),
        ("limit-over", "/v1/bundle?limit=101", "limit 101"),
        ("list-limit-over", "/v1/records/core/memory?limit=101", "limit 101 for a list"),
        ("limit-leading-zero", "/v1/bundle?limit=010", "a leading zero"),
        ("limit-negative", "/v1/bundle?limit=-1", "a sign"),
        ("from-over", "/v1/bundle?from=4294967296", "from past 2^32 - 1"),
        ("changes-limit-over", "/v1/changes?limit=1001", "limit 1001 for the change feed"),
        ("changes-after-text", "/v1/changes?after=abc", "a cursor that isn't a number"),
        ("log-limit-over", "/v1/unlock-log?limit=101", "limit 101 for the log"),
        ("after-too-large", "/v1/changes?after=9007199254740992", "a cursor past 2^53 - 1"),
        ("list-after-colon", "/v1/records/core/memory?after=a:b", "an after that isn't id text"),
    ]
    for name, target, what in queries:
        add(f"decode-query-{name}", f"A query with {what} (rules 3 and 10.8)", "invalid_request", "query", credentials=app, method="GET", target=target)

    add("decode-intent-from-app", "An app request with Sylo-Intent (rule 10.8)", "invalid_request", "an intent", credentials=app, method="GET",
        target="/v1/records/core/memory/m1", intent=INTENT_ID)
    add("decode-intent-on-bundle", "A service request to get_bundle with Sylo-Intent: it takes none (rule 10.8)", "invalid_request", "an intent",
        credentials=service, method="GET", target="/v1/bundle", intent=INTENT_ID)
    add("decode-intent-on-post-intent", "Registering an intent under an intent (rule 10.8)", "invalid_request", "an intent", credentials=service,
        method="POST", target="/v1/intents", intent=INTENT_ID, body=json_text({"intent": b64u(b"signed intent")}))
    add("decode-get-plan-intent", "GET /v1/plan with Sylo-Intent: it takes none (rules 10.8 and 174)", "invalid_request", "an intent", credentials=service,
        method="GET", target="/v1/plan", intent=INTENT_ID)
    add("decode-get-plan-app", "An app doesn't read the plan here (rules 10.5 and 174)", "caller_not_allowed", credentials=app, method="GET", target="/v1/plan")
    add("decode-get-plan-query", "GET /v1/plan takes no query, so no request names another user (rules 10.8 and 174)", "invalid_request", "query",
        credentials=service, method="GET", target="/v1/plan?user=someone")
    add("decode-put-plan", "No route writes a plan (rules 10.2 and 174)", "not_found", credentials=service, method="PUT", target="/v1/plan")

    nested = '{"platform":"ios","x":' + "[" * 15 + "]" * 15 + "}"
    too_deep = '{"platform":"ios","x":' + "[" * 16 + "]" * 16 + "}"
    bad_json = [
        ("not-json", "{platform: ios}", "text that isn't JSON"),
        ("array", '["ios"]', "JSON that isn't an object"),
        ("empty", "", "an empty body"),
        ("repeated-member", '{"platform":"ios","platform":"web"}', "a member twice"),
        ("float", '{"platform":"ios","n":1.5}', "a fraction"),
        ("exponent", '{"platform":"ios","n":1e2}', "an exponent"),
        ("minus-zero", '{"platform":"ios","n":-0}', "-0"),
        ("big-integer", '{"platform":"ios","n":9007199254740992}', "an integer past 2^53 - 1"),
        ("lone-surrogate", '{"platform":"\\ud800"}', "an unpaired surrogate escape"),
        ("trailing-comma", '{"platform":"ios",}', "a trailing comma"),
        ("depth-17", too_deep, "arrays nested 17 deep"),
    ]
    for name, text, what in bad_json:
        add(f"decode-json-{name}", f"A body with {what} (rules 5 and 10.9)", "malformed", credentials=app, method="PUT", target=f"/v1/devices/{device}",
            body=text)
    add("decode-json-depth-huge", "A body nesting 2000 arrays, refused without recursing (rules 5 and 10.9)", "malformed", "deeper than 16",
        credentials=app, method="POST", target="/v1/bundle", body='{"head":' + "[" * 2000 + "]" * 2000 + "}")
    add("decode-json-depth-16", "Nesting 16 deep is strict JSON; the extra member is then refused (rules 5 and 10.9)", "invalid_request",
        "not exactly the listed members", credentials=app, method="PUT", target=f"/v1/devices/{device}", body=nested)
    add("decode-json-missing-body", "A JSON route without a body (rule 10.9)", "malformed", credentials=app, method="POST", target="/v1/bundle")

    def changeset_with(*changes: Value, **extra: Value) -> str:
        return json_text({**changeset, "changes": list(changes), **extra})

    bad_members = [
        ("device-platform-unknown", f"/v1/devices/{device}", "PUT", json_text({"platform": "chromeos"}), "a platform the table doesn't list"),
        ("device-platform-list", f"/v1/devices/{device}", "PUT", json_text({"platform": ["ios"]}), "a list for the platform"),
        ("device-extra-member", f"/v1/devices/{device}", "PUT", json_text({"platform": "ios", "name": "x"}), "a member the table doesn't list"),
        ("device-null", f"/v1/devices/{device}", "PUT", json_text({"platform": None}), "null"),
        ("head-missing", "/v1/bundle", "POST", json_text({}), "no head"),
        ("head-empty", "/v1/bundle", "POST", json_text({"head": ""}), "a head of no bytes"),
        ("head-standard-base64", "/v1/bundle", "POST", json_text({"head": "a+b/"}), "standard base64"),
        ("head-padded", "/v1/bundle", "POST", json_text({"head": b64u(b"head") + "=="}), "padding"),
        ("head-number", "/v1/bundle", "POST", json_text({"head": 7}), "a number for bytes"),
        ("log-id-short", "/v1/unlock-log", "POST", json_text({**log_body, "id": b64u(bytes(15))}), "a log entry id of 15 bytes"),
        ("log-no-id", "/v1/unlock-log", "POST", json_text({"envelope": log_body["envelope"]}), "a log entry without an id"),
        ("changeset-no-changes", "/v1/changesets", "POST", changeset_with(), "no changes"),
        ("changeset-101-changes", "/v1/changesets", "POST", changeset_with(*({**change, "id": f"m{i}"} for i in range(101))), "101 changes"),
        ("changeset-same-record-twice", "/v1/changesets", "POST", changeset_with(change, {**change, "version": 2}), "one record twice"),
        ("changeset-id-short", "/v1/changesets", "POST", changeset_with(change, id=b64u(bytes(15))), "an id of 15 bytes"),
        ("changeset-put-no-envelope", "/v1/changesets", "POST", changeset_with({k: v for k, v in change.items() if k != "envelope"}),
         "a put without an envelope"),
        ("changeset-delete-envelope", "/v1/changesets", "POST", changeset_with({**change, "op": "delete"}), "a delete with an envelope"),
        ("changeset-rewrap-envelope", "/v1/changesets", "POST", changeset_with({**change, "op": "rewrap"}), "a re-wrap with an envelope"),
        ("changeset-rewrap-no-header", "/v1/changesets", "POST", changeset_with({k: v for k, v in rewrap.items() if k != "header"}),
         "a re-wrap without a header"),
        ("changeset-put-header", "/v1/changesets", "POST", changeset_with({**change, "header": b64u(b"header")}), "a put with a header"),
        ("changeset-version-zero", "/v1/changesets", "POST", changeset_with({**change, "version": 0}), "version 0"),
        ("changeset-version-boolean", "/v1/changesets", "POST", changeset_with({**change, "version": True}), "a boolean version"),
        ("changeset-op-unknown", "/v1/changesets", "POST", changeset_with({**change, "op": "patch"}), "an unknown op"),
        ("changeset-scope-unknown", "/v1/changesets", "POST", changeset_with({**change, "scope": "mail"}), "an unknown scope"),
        ("changeset-kind-bad", "/v1/changesets", "POST", changeset_with({**change, "kind": "Memory"}), "a kind in capitals"),
        ("changeset-change-not-object", "/v1/changesets", "POST", changeset_with("put"), "a change that isn't an object"),
        ("changeset-extra-member", "/v1/changesets", "POST", changeset_with({**change, "at": 1}), "a change with an extra member"),
        ("cancel-missing", "/v1/cancels", "POST", json_text({}), "no cancel statement"),
        ("cancel-standard-base64", "/v1/cancels", "POST", json_text({"cancel": "a+b/"}), "a cancel statement in standard base64"),
        ("ark-wrap-missing", "/v1/ark-wrap", "PUT", json_text({}), "no recovery wrap"),
        ("ark-wrap-empty", "/v1/ark-wrap", "PUT", json_text({"wrap": ""}), "a recovery wrap of no bytes"),
        ("ark-wrap-standard-base64", "/v1/ark-wrap", "PUT", json_text({"wrap": "a+b/"}), "a recovery wrap in standard base64"),
        ("head-wrap-empty", "/v1/bundle", "POST", json_text({"head": head, "wrap": ""}), "a head with a recovery wrap of no bytes"),
        ("head-wrap-standard-base64", "/v1/bundle", "POST", json_text({"head": head, "wrap": "a+b/"}), "a head with a recovery wrap in standard base64"),
        ("head-wrap-alone", "/v1/bundle", "POST", json_text(ark_wrap_body), "a recovery wrap with no head"),
    ]
    for name, target, method, text, what in bad_members:
        add(f"decode-body-{name}", f"A body with {what} (rule 10.9)", "invalid_request", credentials=app, method=method, target=target, body=text)

    add("decode-intent-required-get", "A service read without Sylo-Intent (rule 26.1)", "intent_required", credentials=service, method="GET",
        target="/v1/records/core/memory/m1")
    add("decode-intent-required-changeset", "A service changeset without Sylo-Intent (rule 26.1)", "intent_required", credentials=service,
        method="POST", target="/v1/changesets", body=json_text(changeset))
    add("decode-intent-required-log", "A service log append without Sylo-Intent (rule 26.1)", "intent_required", credentials=service,
        method="POST", target="/v1/unlock-log", body=json_text(log_body))
    add("decode-intent-required-rewrap", "A service blob re-wrap without Sylo-Intent (rule 26.1)", "intent_required", credentials=service,
        method="POST", target="/v1/blobs/b1/rewrap", body=json_text(REWRAP_BODY))

    add("decode-order-target-before-route", "A bad character in an unknown path: the target is checked first", "invalid_request", "not a target",
        credentials=app, method="GET", target="/v2/b%20")
    add("decode-order-route-before-size", "A body to an unknown route: the route is checked before the size", "not_found", credentials=app,
        method="POST", target="/v1/accounts", body="x", pad=200000)
    add("decode-order-size-before-credentials", "An oversized body with no credentials: the size is checked first", "too_large",
        credentials="none", method="POST", target="/v1/intents", body="x", pad=16384)
    add("decode-order-credentials-before-caller", "No credentials on an app-only route: credentials are checked before the caller",
        "unauthenticated", credentials="none", method="GET", target="/v1/epochs")
    add("decode-order-caller-before-params", "A bad device id from a service caller: the caller is checked first", "caller_not_allowed",
        credentials=service, method="DELETE", target="/v1/devices/x")
    add("decode-order-params-before-body", "A bad device id with a malformed body: the path is checked before the body", "invalid_request", "path",
        credentials=app, method="PUT", target="/v1/devices/x", body="not json")
    add("decode-order-body-before-intent", "A malformed body without an intent: the body is checked before the intent", "malformed",
        credentials=service, method="POST", target="/v1/changesets", body="not json")

    routine_read = {"credentials": service, "method": "GET", "target": f"/v1/records/{ROUTINE}/state/s1", "intent": INTENT_ID}
    add("decode-routine-receipt", "A service read under a routine intent, with the receipt that binds its activation (rule 82)", **routine_read,
        receipt=receipt, **activation)
    read = {"credentials": service, "method": "GET", "target": "/v1/records/core/memory/m1", "intent": INTENT_ID}
    add("decode-activation-required-none", "A service request under an intent with neither activation header (rule 26.1)", "activation_required",
        **read)
    add("decode-activation-required-no-request", "Sylo-Activation without Sylo-Activation-Request (rule 26.1)", "activation_required", **read,
        activation=activation["activation"])
    add("decode-activation-required-no-key", "Sylo-Activation-Request without Sylo-Activation (rule 26.1)", "activation_required", **read,
        activation_request=activation["activation_request"])
    add("decode-activation-required-receipt-only", "A receipt alone is no activation (rule 26.1)", "activation_required", **read, receipt=receipt)
    add("decode-order-intent-before-activation", "No Sylo-Intent and no activation headers: the intent is checked first (rule 26.1)",
        "intent_required", credentials=service, method="POST", target="/v1/blobs/b1/rewrap", body=json_text(REWRAP_BODY))
    add("decode-activation-from-app", "An app request with Sylo-Activation (rule 10.8)", "invalid_request", "an activation header", credentials=app,
        method="GET", target="/v1/records/core/memory/m1", activation=activation["activation"])
    add("decode-receipt-from-app", "An app request with Sylo-Receipt (rule 10.8)", "invalid_request", "an activation header", credentials=app,
        method="GET", target="/v1/blobs/b1", receipt=receipt)
    add("decode-activation-on-bundle", "A service get_bundle with activation headers: it takes no intent (rule 10.8)", "invalid_request",
        "an activation header", credentials=service, method="GET", target="/v1/bundle", **activation)
    add("decode-activation-on-post-intent", "Registering an intent with activation headers: registering takes none (rules 10.8 and 27)",
        "invalid_request", "an activation header", credentials=service, method="POST", target="/v1/intents",
        body=json_text({"intent": b64u(b"signed intent")}), **activation)
    add("decode-receipt-on-post-cancel", "A service post_cancel with Sylo-Receipt: it takes no intent (rule 10.8)", "invalid_request",
        "an activation header", credentials=service, method="POST", target="/v1/cancels", body=json_text(cancel_body), receipt=receipt)
    add("decode-intent-on-post-cancel", "A service post_cancel with Sylo-Intent: it takes none (rule 10.8)", "invalid_request", "an intent",
        credentials=service, method="POST", target="/v1/cancels", body=json_text(cancel_body), intent=INTENT_ID)
    add("decode-order-activation-header-before-body", "Sylo-Activation from an app, with a malformed body: the header is checked first (rule 10.8)",
        "invalid_request", "an activation header", credentials=app, method="POST", target="/v1/changesets", body="not json",
        activation=activation["activation"])
    for name, size in ACTIVATION_HEADERS.items():
        header = "Sylo-" + "-".join(part.capitalize() for part in name.split("_"))
        headers = {**activation, "receipt": receipt}
        add(f"decode-header-{name.replace('_', '-')}-at-limit", f"A {header} of {size} bytes is accepted (rule 82)", **routine_read,
            **{**headers, name: b64u(bytes(size))})
        add(f"decode-header-{name.replace('_', '-')}-over-limit", f"A {header} of {size + 1} bytes (rules 82 and 10.8)", "invalid_request",
            "breaks its format", **routine_read, **{**headers, name: b64u(bytes(size + 1))})
        add(f"decode-header-{name.replace('_', '-')}-empty", f"An empty {header} (rules 82 and 10.8)", "invalid_request", "breaks its format",
            **routine_read, **{**headers, name: ""})
    add("decode-header-activation-padded", "A Sylo-Activation with base64 padding (rules 82 and 10.8)", "invalid_request", "breaks its format",
        **read, **{**activation, "activation": activation["activation"] + "="})
    add("decode-header-activation-request-standard-base64", "A Sylo-Activation-Request in standard base64 (rules 82 and 10.8)", "invalid_request",
        "breaks its format", **read, **{**activation, "activation_request": "a+b/"})

    device_put = {"credentials": app, "method": "PUT", "target": f"/v1/devices/{device}", "body": json_text({"platform": "ios"})}
    add("decode-proof-required-put", "put_device without Sylo-Proof (rule 86.1)", "proof_required", **device_put)
    add("decode-proof-required-delete", "delete_device without Sylo-Proof (rule 86.1)", "proof_required", credentials=app, method="DELETE",
        target=f"/v1/devices/{device}")
    add("decode-proof-from-service", "A service request with Sylo-Proof (rule 10.8)", "invalid_request", "a proof", credentials=service,
        method="POST", target="/v1/changesets", intent=INTENT_ID, body=json_text(changeset), proof=proof, **activation)
    add("decode-proof-on-get-devices", "Sylo-Proof to an app route that takes none (rule 10.8)", "invalid_request", "a proof", credentials=app,
        method="GET", target="/v1/devices", proof=proof)
    add("decode-proof-on-bundle-head", "Sylo-Proof with a bundle head, which carries the identity key's signature instead (rules 10.8 and 22)",
        "invalid_request", "a proof", credentials=app, method="POST", target="/v1/bundle", body=json_text({"head": head}), proof=proof)
    add("decode-proof-on-post-cancel", "Sylo-Proof with a cancel statement, which carries its own signature (rules 10.8 and 85)", "invalid_request",
        "a proof", credentials=app, method="POST", target="/v1/cancels", body=json_text(cancel_body), proof=proof)
    add("decode-proof-on-read", "Sylo-Proof with an app read: reads take none (rules 10.8 and 85)", "invalid_request", "a proof", credentials=app,
        method="GET", target="/v1/records/core/memory/m1", proof=proof)
    add("decode-proof-on-get-ark-wrap", "Sylo-Proof with a read of the recovery wrap, which a device not yet listed makes (rules 10.8 and 97)",
        "invalid_request", "a proof", credentials=app, method="GET", target="/v1/ark-wrap", proof=proof)
    for name, method, target, extra in [
        ("changeset", "POST", "/v1/changesets", {"body": json_text(changeset)}),
        ("put-blob", "PUT", "/v1/blobs/b1", {}),
        ("rewrap-blob", "POST", "/v1/blobs/b1/rewrap", {"body": json_text(REWRAP_BODY)}),
        ("delete-blob", "DELETE", f"/v1/blobs/b1?idem={IDEM}", {}),
        ("unlock-log", "POST", "/v1/unlock-log", {"body": json_text(log_body)}),
        ("ark-wrap", "PUT", "/v1/ark-wrap", {"body": json_text(ark_wrap_body)}),
    ]:
        add(f"decode-proof-required-{name}", f"An app {method} {target} without Sylo-Proof: every app write takes one (rule 86.1)", "proof_required",
            credentials=app, method=method, target=target, **extra)
    add("decode-proof-not-from-service-write", "A service write needs no request proof: it has its activation (rules 82 and 85)", credentials=service,
        method="DELETE", target=f"/v1/blobs/b1?idem={IDEM}", intent=INTENT_ID, **activation)
    add("decode-proof-at-limit", "A request proof of 2048 bytes is accepted (rule 85)", credentials=app, method="DELETE",
        target=f"/v1/devices/{device}", proof=b64u(bytes(2048)))
    add("decode-proof-over-limit", "A request proof of 2049 bytes (rules 85 and 10.8)", "invalid_request", "proof breaks its format",
        credentials=app, method="DELETE", target=f"/v1/devices/{device}", proof=b64u(bytes(2049)))
    add("decode-proof-empty", "An empty Sylo-Proof (rules 85 and 10.8)", "invalid_request", "proof breaks its format", **device_put, proof="")
    add("decode-order-body-before-proof", "A malformed body without Sylo-Proof: the body is checked first", "malformed",
        **{**device_put, "body": "not json"})
    add("decode-order-proof-header-before-body", "Sylo-Proof where none is taken, with a malformed body: the header is checked first (rule 10.8)",
        "invalid_request", "a proof", credentials=app, method="POST", target="/v1/bundle", body="not json", proof=proof)

    # An unknown top-level member on every JSON route (rules 5 and 10.9).
    for name, credentials, target, body, extra in [
        ("bundle-head", app, "/v1/bundle", {"head": head}, {}),
        ("intent", service, "/v1/intents", {"intent": b64u(b"signed intent")}, {}),
        ("changeset", app, "/v1/changesets", changeset, {"proof": proof}),
        ("rewrap-blob", app, "/v1/blobs/b1/rewrap", REWRAP_BODY, {"proof": proof}),
        ("unlock-log", app, "/v1/unlock-log", log_body, {"proof": proof}),
        ("cancel", app, "/v1/cancels", cancel_body, {}),
    ]:
        add(f"decode-unknown-member-{name}", f"A {name.replace('-', ' ')} body with a member its table doesn't list (rules 5 and 10.9)",
            "invalid_request", "not exactly the listed members", credentials=credentials, method="POST", target=target,
            body=json_text({**body, "later": 1}), **extra)
    add("decode-unknown-member-ark-wrap", "A recovery wrap body with a member its table doesn't list (rules 5 and 10.9)", "invalid_request",
        "not exactly the listed members", credentials=app, method="PUT", target="/v1/ark-wrap", body=json_text({**ark_wrap_body, "later": 1}),
        proof=proof)
    add("decode-intent-on-ark-wrap", "An app read of the recovery wrap with Sylo-Intent (rule 10.8)", "invalid_request", "an intent", credentials=app,
        method="GET", target="/v1/ark-wrap", intent=INTENT_ID)
    add("decode-activation-request-on-bundle", "Sylo-Activation-Request alone, to a route that takes no intent (rule 10.8)", "invalid_request",
        "an activation header", credentials=service, method="GET", target="/v1/bundle", activation_request=activation["activation_request"])
    add("decode-body-change-id-colon", "A change whose id isn't id text, its only flaw (rule 10.9)", "invalid_request", "id breaks", credentials=app,
        method="POST", target="/v1/changesets", proof=proof, body=json_text({**changeset, "changes": [{**change, "id": "a:b"}]}))
    add("decode-body-change-op-only", "A change whose op is unknown, its only flaw (rule 10.9)", "invalid_request", "op breaks", credentials=app,
        method="POST", target="/v1/changesets", proof=proof,
        body=json_text({**changeset, "changes": [{"op": "patch", "scope": "core", "kind": "memory", "id": "m1", "version": 1}]}))
    add("decode-order-member-before-intent", "A bad member and no Sylo-Intent: the body is checked before the intent (rule 10.9)", "invalid_request",
        "op breaks", credentials=service, method="POST", target="/v1/changesets",
        body=json_text({**changeset, "changes": [{"op": "patch", "scope": "core", "kind": "memory", "id": "m1", "version": 1}]}))
    add("decode-body-on-delete", "A DELETE with a body: its limit is 0 (rule 10.3)", "too_large", credentials=app, method="DELETE",
        target=f"/v1/blobs/b1?idem={IDEM}", body="{}", proof=proof)
    add("decode-delete-blob-no-idem", "A blob delete without its idempotency key (rules 52 and 10.8)", "invalid_request", "query idem missing",
        credentials=app, method="DELETE", target="/v1/blobs/b1", proof=proof)
    add("decode-delete-blob-idem-short", "A blob delete whose idempotency key is 15 bytes (rules 52 and 10.8)", "invalid_request", "query idem value",
        credentials=app, method="DELETE", target=f"/v1/blobs/b1?idem={b64u(bytes(15))}", proof=proof)
    for name, value in (("short", b64u(bytes(15))), ("long", b64u(bytes(17))), ("non-canonical", "A" * 21 + "B")):
        add(f"decode-rewrap-blob-id-{name}", f"A blob re-wrap whose id is {name.replace('-', ' ')} (rules 51 and 10.9)", "invalid_request", "id breaks",
            credentials=app, method="POST", target="/v1/blobs/b1/rewrap", proof=proof, body=json_text({**REWRAP_BODY, "id": value}))
    add("decode-delete-blob-idem-twice", "A blob delete naming its key twice (rules 3 and 10.8)", "invalid_request", "query idem", credentials=app,
        method="DELETE", target=f"/v1/blobs/b1?idem={IDEM}&idem={IDEM}", proof=proof)
    add("decode-one-byte-body-on-get", "A GET with a 1-byte body (rule 10.3)", "too_large", credentials=service, method="GET", target="/v1/bundle",
        body="x")
    add("decode-body-changeset-id-long", "A changeset id of 17 bytes (rule 10.9)", "invalid_request", credentials=app, method="POST",
        target="/v1/changesets", proof=proof, body=json_text({**changeset, "id": b64u(bytes(17))}))
    add("decode-body-log-id-long", "A log entry id of 17 bytes (rule 10.9)", "invalid_request", credentials=app, method="POST", target="/v1/unlock-log",
        proof=proof, body=json_text({**log_body, "id": b64u(bytes(17))}))


def deposit_cases(cases: Cases) -> None:
    """Deposits and the key-release Worker as a caller of its own (rules 99 to 104), added in 1.1."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    service, app, keyrelease = "signature", "bearer", "keyrelease"
    proof = b64u(label("request proof", 250))
    activation = {"activation": b64u(label("activation key", 105)), "activation_request": b64u(label("activation request", 260))}
    deposit_body = {"intent": b64u(b"signed routine intent"), "deposit": b64u(b"deposit envelope")}
    deposit_target = f"/v1/deposits/{INTENT_ID}"

    add("decode-put-deposit", "POST /v1/deposits from an app caller with its request proof is accepted (rules 85 and 100)", credentials=app,
        method="POST", target="/v1/deposits", body=json_text(deposit_body), proof=proof)
    add("decode-get-deposit", "GET /v1/deposits/{intent} from the key-release Worker is accepted (rules 101 and 104)", credentials=keyrelease,
        method="GET", target=deposit_target)
    add("decode-delete-deposit", "DELETE /v1/deposits/{intent} from an app caller with its request proof is accepted (rules 85 and 102)",
        credentials=app, method="DELETE", target=deposit_target, proof=proof)
    add("decode-get-bundle-keyrelease", "GET /v1/bundle from the key-release Worker is accepted: it checks the chain before each redemption (rule 104)",
        credentials=keyrelease, method="GET", target="/v1/bundle?from=0&limit=100")

    for name, credentials, method, target, extra in [
        ("edge-gets-deposit", service, "GET", deposit_target, {}),
        ("app-gets-deposit", app, "GET", deposit_target, {}),
        ("edge-puts-deposit", service, "POST", "/v1/deposits", {"body": json_text(deposit_body)}),
        ("keyrelease-puts-deposit", keyrelease, "POST", "/v1/deposits", {"body": json_text(deposit_body)}),
        ("edge-deletes-deposit", service, "DELETE", deposit_target, {}),
        ("keyrelease-deletes-deposit", keyrelease, "DELETE", deposit_target, {}),
        ("keyrelease-reads-record", keyrelease, "GET", "/v1/records/core/memory/m1", {}),
        ("keyrelease-posts-intent", keyrelease, "POST", "/v1/intents", {"body": json_text({"intent": b64u(b"signed intent")})}),
        ("keyrelease-posts-cancel", keyrelease, "POST", "/v1/cancels", {"body": json_text({"cancel": b64u(b"signed cancel statement")})}),
        ("keyrelease-gets-ark-wrap", keyrelease, "GET", "/v1/ark-wrap", {}),
    ]:
        add(f"decode-caller-{name}", f"The route doesn't take a {CALLERS[credentials]} caller (rules 10.5 and 104)", "caller_not_allowed",
            credentials=credentials, method=method, target=target, **extra)

    for name, value, what in [
        ("short-text", INTENT_ID[:42], "42 characters"),
        ("31-bytes", b64u(bytes(31)), "31 bytes"),
        ("33-bytes", b64u(bytes(33)), "33 bytes"),
        ("non-canonical", "A" * 42 + "B", "fill bits in its last character"),
        ("colon", INTENT_ID[:42] + ":", "a colon"),
    ]:
        add(f"decode-param-deposit-intent-{name}", f"A deposit's intent id of {what} (rules 101 and 10.8)", "invalid_request", "path",
            credentials=keyrelease, method="GET", target=f"/v1/deposits/{value}")
    add("decode-param-delete-deposit-intent-short", "A deposit delete naming an intent id of 31 bytes (rules 102 and 10.8)", "invalid_request", "path",
        credentials=app, method="DELETE", target=f"/v1/deposits/{b64u(bytes(31))}", proof=proof)

    text = json_text(deposit_body)
    add("decode-put-deposit-body-at-limit", "A put deposit body of exactly 32768 bytes is accepted (rule 10.3)", credentials=app, method="POST",
        target="/v1/deposits", body=text, pad=32768 - len(text), proof=proof)
    add("decode-put-deposit-body-over-limit", "A put deposit body of 32769 bytes (rule 10.3)", "too_large", credentials=app, method="POST",
        target="/v1/deposits", body=text, pad=32769 - len(text))
    for name, template, size in [
        ("deposit-intent", {**deposit_body, "intent": "$zeros"}, 4096),
        ("deposit", {**deposit_body, "deposit": "$zeros"}, 8208),
    ]:
        add(f"decode-member-{name}-at-limit", f"A {name.replace('-', ' ')} of {size} bytes is accepted (rule 100)", credentials=app, method="POST",
            target="/v1/deposits", body=json_text(template), zeros=size, proof=proof)
        add(f"decode-member-{name}-over-limit", f"A {name.replace('-', ' ')} of {size + 1} bytes (rules 100 and 10.9)", "invalid_request",
            credentials=app, method="POST", target="/v1/deposits", body=json_text(template), zeros=size + 1, proof=proof)

    for name, body, what in [
        ("no-extra", {"test_limit": 1000000}, "no extra"),
        ("extra-negative", {"extra": -1}, "a negative extra"),
        ("extra-over-bound", {"extra": 10**12 + 1}, "an extra over a terabyte"),
        ("test-limit-small", {"extra": 0, "test_limit": 999999}, "a test limit under a megabyte"),
        ("unknown-member", {"extra": 0, "plan": "pro"}, "a member the route does not list"),
        ("docs-unknown", {"extra": 0, "docs": "elsewhere"}, "a docs that is neither blobs nor object"),
    ]:
        add(f"decode-body-put-storage-room-{name}", f"A put storage room body with {what} (rules 176 and 10.9)", "invalid_request", credentials=service,
            method="PUT", target="/v1/usage/room", body=json_text(body))

    add("decode-body-put-storage-room-extra-fraction", "A put storage room body whose extra is not a whole number (rules 176 and 10.9)", "malformed",
        credentials=service, method="PUT", target="/v1/usage/room", body='{"extra":1.5}')

    for name, body, what in [
        ("no-deposit", {"intent": deposit_body["intent"]}, "no deposit"),
        ("no-intent", {"deposit": deposit_body["deposit"]}, "no intent"),
        ("empty-deposit", {**deposit_body, "deposit": ""}, "a deposit of no bytes"),
        ("deposit-standard-base64", {**deposit_body, "deposit": "a+b/"}, "a deposit in standard base64"),
        ("intent-number", {**deposit_body, "intent": 7}, "a number for the intent"),
    ]:
        add(f"decode-body-put-deposit-{name}", f"A put deposit body with {what} (rules 100 and 10.9)", "invalid_request", credentials=app,
            method="POST", target="/v1/deposits", body=json_text(body), proof=proof)
    add("decode-unknown-member-put-deposit", "A put deposit body with a member its table doesn't list (rules 5 and 10.9)", "invalid_request",
        "not exactly the listed members", credentials=app, method="POST", target="/v1/deposits", body=json_text({**deposit_body, "later": 1}),
        proof=proof)

    add("decode-proof-required-put-deposit", "An app put deposit without Sylo-Proof: every app write takes one (rules 85 and 86.1)", "proof_required",
        credentials=app, method="POST", target="/v1/deposits", body=json_text(deposit_body))
    add("decode-proof-required-delete-deposit", "An app deposit delete without Sylo-Proof (rules 85 and 86.1)", "proof_required", credentials=app,
        method="DELETE", target=deposit_target)
    add("decode-proof-on-get-deposit", "Sylo-Proof on a key-release request: only app requests carry one (rule 10.8)", "invalid_request", "a proof",
        credentials=keyrelease, method="GET", target=deposit_target, proof=proof)
    add("decode-intent-on-get-deposit", "A key-release request with Sylo-Intent: it takes none (rules 10.8 and 104)", "invalid_request", "an intent",
        credentials=keyrelease, method="GET", target=deposit_target, intent=INTENT_ID)
    add("decode-intent-on-bundle-keyrelease", "A key-release get_bundle with Sylo-Intent (rules 10.8 and 104)", "invalid_request", "an intent",
        credentials=keyrelease, method="GET", target="/v1/bundle", intent=INTENT_ID)
    add("decode-activation-on-get-deposit", "A key-release request with the activation's headers: it takes none (rules 10.8 and 104)",
        "invalid_request", "an activation header", credentials=keyrelease, method="GET", target=deposit_target, **activation)
    add("decode-receipt-on-get-deposit", "A key-release request with Sylo-Receipt (rules 10.8 and 104)", "invalid_request", "an activation header",
        credentials=keyrelease, method="GET", target=deposit_target, receipt=b64u(label("receipt", 400)))
    add("decode-body-on-get-deposit", "A deposit read with a body: its limit is 0 (rule 10.3)", "too_large", credentials=keyrelease, method="GET",
        target=deposit_target, body="{}")
    add("decode-order-caller-before-params-deposit", "A bad intent id from the edge's key: the caller is checked first (rules 10.5 and 10.8)",
        "caller_not_allowed", credentials=service, method="GET", target="/v1/deposits/x")
    add("decode-not-found-deposits-get", "GET on the deposits' collection: no route has it (rule 10.2)", "not_found", credentials=keyrelease,
        method="GET", target="/v1/deposits")
    add("decode-not-found-deposit-put", "PUT on a deposit's path: deposits are put with POST (rule 10.2)", "not_found", credentials=app, method="PUT",
        target=deposit_target)
    add("decode-credentials-keyrelease-and-token", "A key-release signature with a session token: both credentials (rule 10.4)", "unauthenticated",
        credentials="both", method="GET", target=deposit_target)


def push_cases(cases: Cases) -> None:
    """Push tokens and notifications (rules 105 to 108), added in 1.2."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    service, app, keyrelease = "signature", "bearer", "keyrelease"
    proof = b64u(label("request proof", 250))
    activation = {"activation": b64u(label("activation key", 105)), "activation_request": b64u(label("activation request", 260))}
    device = b64u(label("device", 16))
    push = f"/v1/devices/{device}/push"
    # Few distinct digits, so a secret scanner reads it as the made-up token it is.
    apns_token = "a1b2" * 16
    fcm_token = "c9Xq-2:APA91bH_" + "k" * 140
    apns = {"service": "apns", "token": apns_token, "environment": "production"}
    fcm = {"service": "fcm", "token": fcm_token}

    add("decode-put-push-token-apns", "PUT /v1/devices/{device}/push with an APNs token for production, from an app caller with its proof (rule 106)",
        credentials=app, method="PUT", target=push, body=json_text(apns), proof=proof)
    add("decode-put-push-token-apns-development", "An APNs token for the development environment (rule 105)", credentials=app, method="PUT",
        target=push, body=json_text({**apns, "environment": "development"}), proof=proof)
    add("decode-put-push-token-fcm", "An FCM registration token, which has no environment (rule 105)", credentials=app, method="PUT", target=push,
        body=json_text(fcm), proof=proof)
    add("decode-put-push-token-sealed", "A push token whose app opens a sealed notice (rule 105, version 1.11)", credentials=app, method="PUT", target=push,
        body=json_text({**apns, "sealed": True}), proof=proof)
    add("decode-put-push-token-fcm-sealed-false", "An FCM token saying its app does not open a sealed notice (rule 105)", credentials=app, method="PUT",
        target=push, body=json_text({**fcm, "sealed": False}), proof=proof)
    add("decode-body-put-push-token-sealed-text", "A push token body with sealed as text (rules 105 and 10.9)", "invalid_request", "sealed breaks its rules",
        credentials=app, method="PUT", target=push, body=json_text({**fcm, "sealed": "yes"}), proof=proof)
    add("decode-put-push-token-chats", "A push token whose app opens the alert of a chat, beside a sealed notice (rule 105, change chats)", credentials=app,
        method="PUT", target=push, body=json_text({**apns, "sealed": True, "chats": True}), proof=proof)
    add("decode-put-push-token-fcm-chats", "An FCM token whose app opens the alert of a chat (rule 105, change chats)", credentials=app, method="PUT",
        target=push, body=json_text({**fcm, "chats": True}), proof=proof)
    add("decode-body-put-push-token-chats-number", "A push token body with chats as a number (rules 105 and 10.9)", "invalid_request",
        "chats breaks its rules", credentials=app, method="PUT", target=push, body=json_text({**fcm, "chats": 1}), proof=proof)
    add("decode-delete-push-token", "DELETE /v1/devices/{device}/push from an app caller with its proof (rule 107)", credentials=app,
        method="DELETE", target=push, proof=proof)
    add("decode-post-notify-message", "POST /v1/notify naming a message, from the edge with no intent (rule 108)", credentials=service,
        method="POST", target="/v1/notify", body=json_text({"kind": "message"}))
    add("decode-post-notify-card", "POST /v1/notify naming a card that waits (rule 108)", credentials=service, method="POST", target="/v1/notify",
        body=json_text({"kind": "card"}))
    add("decode-post-notify-task", "POST /v1/notify naming a task your Sylo finished (rules 108 and 109, version 1.8)", credentials=service,
        method="POST", target="/v1/notify", body=json_text({"kind": "task"}))
    add("decode-post-notify-people", "POST /v1/notify naming another person's item, by its kind alone (rules 108 and 109, change people-alerts)",
        credentials=service, method="POST", target="/v1/notify", body=json_text({"kind": "people"}))

    for name, token, what, error in [
        ("apns-8-bytes", "ab" * 8, "8 bytes, the fewest", None),
        ("apns-100-bytes", "ab" * 100, "100 bytes, the most", None),
        ("apns-7-bytes", "ab" * 7, "7 bytes", "invalid_request"),
        ("apns-101-bytes", "ab" * 101, "101 bytes", "invalid_request"),
        ("apns-odd-length", "ab" * 16 + "a", "an odd number of hex digits", "invalid_request"),
        ("apns-uppercase", "AB" * 32, "uppercase hex", "invalid_request"),
        ("apns-not-hex", "zz" * 32, "letters that aren't hex", "invalid_request"),
        ("apns-dot-dot", "..", "a path segment's dots", "invalid_request"),
    ]:
        add(f"decode-push-token-{name}", f"An APNs token of {what} (rules 105 and 10.9)", error, None if error is None else "token breaks",
            credentials=app, method="PUT", target=push, body=json_text({**apns, "token": token}), proof=proof)
    for name, token, what, error in [
        ("fcm-1-character", "k", "1 character, the fewest", None),
        ("fcm-4096-characters", "k" * 4096, "4096 characters, the most", None),
        ("fcm-4097-characters", "k" * 4097, "4097 characters", "invalid_request"),
        ("fcm-empty", "", "no characters", "invalid_request"),
        ("fcm-dot", fcm_token + ".", "a dot", "invalid_request"),
        ("fcm-slash", fcm_token + "/", "a slash", "invalid_request"),
        ("fcm-space", "a b", "a space", "invalid_request"),
    ]:
        add(f"decode-push-token-{name}", f"An FCM token of {what} (rules 105 and 10.9)", error, None if error is None else "token breaks",
            credentials=app, method="PUT", target=push, body=json_text({**fcm, "token": token}), proof=proof)
    for name, body, what, because in [
        ("apns-no-environment", {"service": "apns", "token": apns_token}, "an APNs token with no environment", "not exactly the listed members"),
        ("fcm-environment", {**fcm, "environment": "production"}, "an FCM token with an environment", "not exactly the listed members"),
        ("environment-sandbox", {**apns, "environment": "sandbox"}, "an environment rule 105 doesn't list", "environment breaks"),
        ("service-unknown", {**fcm, "service": "webpush"}, "a push service rule 105 doesn't list", "service breaks"),
        ("service-upper", {**apns, "service": "APNS"}, "a push service in capitals", "not exactly the listed members"),
        ("no-token", {"service": "fcm"}, "no token", "not exactly the listed members"),
        ("token-number", {**fcm, "token": 7}, "a number for the token", "token breaks"),
        ("extra-member", {**apns, "platform": "ios"}, "a member its table doesn't list", "not exactly the listed members"),
    ]:
        add(f"decode-body-put-push-token-{name}", f"A push token body with {what} (rules 105 and 10.9)", "invalid_request", because,
            credentials=app, method="PUT", target=push, body=json_text(body), proof=proof)
    text = json_text(fcm)
    add("decode-put-push-token-body-at-limit", "A put push token body of exactly 8192 bytes is accepted (rule 10.3)", credentials=app,
        method="PUT", target=push, body=text, pad=8192 - len(text), proof=proof)
    add("decode-put-push-token-body-over-limit", "A put push token body of 8193 bytes (rule 10.3)", "too_large", credentials=app, method="PUT",
        target=push, body=text, pad=8193 - len(text))
    add("decode-param-push-device-short", "A push token for a device id of 15 bytes (rule 10.8)", "invalid_request", "path", credentials=app,
        method="PUT", target=f"/v1/devices/{b64u(bytes(15))}/push", body=json_text(apns), proof=proof)
    add("decode-param-push-delete-device-long", "A push token delete for a device id of 17 bytes (rule 10.8)", "invalid_request", "path",
        credentials=app, method="DELETE", target=f"/v1/devices/{b64u(bytes(17))}/push", proof=proof)
    add("decode-proof-required-put-push-token", "An app's put push token without Sylo-Proof: every app write takes one (rules 85 and 86.1)",
        "proof_required", credentials=app, method="PUT", target=push, body=json_text(apns))
    add("decode-proof-required-delete-push-token", "An app's push token delete without Sylo-Proof (rules 85 and 86.1)", "proof_required",
        credentials=app, method="DELETE", target=push)
    add("decode-order-body-before-proof-push", "A push token body breaking its rules and no proof: the body is checked first (rule 10.9)",
        "invalid_request", "not exactly the listed members", credentials=app, method="PUT", target=push, body=json_text({"service": "apns"}))

    for name, credentials, method, target, extra in [
        ("edge-puts-push-token", service, "PUT", push, {"body": json_text(apns)}),
        ("keyrelease-puts-push-token", keyrelease, "PUT", push, {"body": json_text(apns)}),
        ("edge-deletes-push-token", service, "DELETE", push, {}),
        ("app-notifies", app, "POST", "/v1/notify", {"body": json_text({"kind": "message"})}),
        ("keyrelease-notifies", keyrelease, "POST", "/v1/notify", {"body": json_text({"kind": "message"})}),
    ]:
        add(f"decode-caller-{name}", f"The route doesn't take a {CALLERS[credentials]} caller (rule 10.5)", "caller_not_allowed",
            credentials=credentials, method=method, target=target, **extra)

    for name, body, what, because in [
        ("kind-unknown", {"kind": "reply"}, "a kind rule 108 doesn't list", "kind breaks"),
        ("no-kind", {}, "no kind", "not exactly the listed members"),
        ("text", {"kind": "message", "text": "Your table is booked"}, "words of a message, which it never carries", "not exactly the listed members"),
        ("title", {"kind": "card", "title": "Approve"}, "a title", "not exactly the listed members"),
        ("kind-number", {"kind": 1}, "a number for the kind", "kind breaks"),
        ("kind-ask", {"kind": "ask"}, "a kind rule 189 keeps for later", "kind breaks"),
        ("kind-group", {"kind": "group"}, "a kind rule 189 keeps for later", "kind breaks"),
        ("kind-keys", {"kind": "keys"}, "a kind rule 189 keeps for later", "kind breaks"),
    ]:
        add(f"decode-body-post-notify-{name}", f"A notify body with {what} (rules 108 and 10.9)", "invalid_request", because, credentials=service,
            method="POST", target="/v1/notify", body=json_text(body))
    notify = json_text({"kind": "message"})
    add("decode-post-notify-body-at-limit", "A notify body of exactly 4096 bytes is accepted (rule 10.3)", credentials=service, method="POST",
        target="/v1/notify", body=notify, pad=4096 - len(notify))
    add("decode-post-notify-body-over-limit", "A notify body of 4097 bytes (rule 10.3)", "too_large", credentials=service, method="POST",
        target="/v1/notify", body=notify, pad=4097 - len(notify))
    notice_id = b64u(label("notice id", 16))
    notice_at = {"id": notice_id, "envelope": b64u(label("notice envelope", NOTICE_ENVELOPE_BYTES))}
    add("decode-post-notify-notice", "POST /v1/notify with a sealed notice, whose id and envelope the backend never opens (rules 108 and 109, version 1.11)",
        credentials=service, method="POST", target="/v1/notify", body=json_text({"kind": "message", "notice": {**notice_at, "envelope": b64u(label("notice envelope", 600))}}))
    add("decode-post-notify-notice-largest", "A notice whose envelope is 2304 bytes, 3072 characters (rule 108)", credentials=service, method="POST",
        target="/v1/notify", body=json_text({"kind": "card", "notice": notice_at}))
    for name, notice, what, because in [
        ("notice-envelope-long", {**notice_at, "envelope": b64u(label("notice envelope", NOTICE_ENVELOPE_BYTES + 1))}, "an envelope of 2305 bytes", "envelope breaks its rules"),
        ("notice-envelope-empty", {**notice_at, "envelope": ""}, "an empty envelope", "envelope breaks its rules"),
        ("notice-id-short", {**notice_at, "id": b64u(bytes(15))}, "an id of 15 bytes", "id breaks its rules"),
        ("notice-id-long", {**notice_at, "id": b64u(bytes(17))}, "an id of 17 bytes", "id breaks its rules"),
        ("notice-no-id", {"envelope": notice_at["envelope"]}, "an envelope and no id", "not exactly the listed members"),
        ("notice-text", {**notice_at, "text": "Your table is booked"}, "words of a message in the clear beside the envelope", "not exactly the listed members"),
        ("notice-padded", {**notice_at, "envelope": notice_at["envelope"] + "="}, "an envelope with padding", "envelope breaks its rules"),
        ("notice-string", "AAAA", "a notice that is not an object", "notice breaks its rules"),
    ]:
        add(f"decode-body-post-notify-{name}", f"A notify body with {what} (rules 108 and 10.9)", "invalid_request", because, credentials=service,
            method="POST", target="/v1/notify", body=json_text({"kind": "message", "notice": notice}))
    add("decode-body-post-notify-people-notice", "A notify body of kind people with a notice, which it never takes (rules 108 and 10.9)", "invalid_request",
        "not exactly the listed members", credentials=service, method="POST", target="/v1/notify", body=json_text({"kind": "people", "notice": notice_at}))
    alert = b64u(label("chat alert", CHAT_ALERT_BYTES))
    add("decode-post-notify-chat", "POST /v1/notify with a chat's alert, which the backend can't open (rule 238)", credentials=service, method="POST",
        target="/v1/notify", body=json_text({"kind": "chat", "alert": alert}))
    for name, body, what, because in [
        ("short", {"kind": "chat", "alert": b64u(bytes(2303))}, "an alert of 2303 bytes", "alert breaks"),
        ("long", {"kind": "chat", "alert": b64u(bytes(2305))}, "an alert of 2305 bytes", "alert breaks"),
        ("no-alert", {"kind": "chat"}, "no alert", "not exactly the listed members"),
        ("notice", {"kind": "chat", "alert": alert, "notice": {**notice_at, "envelope": b64u(bytes(40))}}, "a notice beside the alert", "not exactly the listed members"),
        ("from", {"kind": "chat", "alert": alert, "from": b64u(bytes(32))}, "the account it is from", "not exactly the listed members"),
    ]:
        add(f"decode-body-post-notify-chat-{name}", f"A notify body of kind chat with {what} (rules 238 and 10.9)", "invalid_request", because,
            credentials=service, method="POST", target="/v1/notify", body=json_text(body))
    add("decode-body-post-notify-message-alert", "A notify body of kind message with a chat's alert (rules 108 and 10.9)", "invalid_request",
        "not exactly the listed members", credentials=service, method="POST", target="/v1/notify", body=json_text({"kind": "message", "alert": alert}))
    add("decode-post-notify-malformed", "A notify body that isn't JSON (rule 10.9)", "malformed", credentials=service, method="POST",
        target="/v1/notify", body="message")
    add("decode-intent-on-post-notify", "A notify request with Sylo-Intent: it reads nothing, so it takes none (rules 10.8 and 108)",
        "invalid_request", "an intent", credentials=service, method="POST", target="/v1/notify", body=notify, intent=INTENT_ID)
    add("decode-activation-on-post-notify", "A notify request with the activation's headers (rules 10.8 and 108)", "invalid_request",
        "an activation header", credentials=service, method="POST", target="/v1/notify", body=notify, **activation)
    add("decode-not-found-get-notify", "GET on /v1/notify: no route has it (rule 10.2)", "not_found", credentials=service, method="GET",
        target="/v1/notify")
    add("decode-not-found-get-push-token", "GET on a device's push token: no answer holds one (rules 10.2 and 112)", "not_found", credentials=app,
        method="GET", target=push)


def feedback_cases(cases: Cases) -> None:
    """Reports to the team (rules 113 and 114), added in 1.3."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    def post(case_id: str, description: str, body: Value, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        add(case_id, description, error, because, credentials="bearer", method="POST", target="/v1/feedback", body=json_text(body), **inputs)

    service, app, keyrelease = "signature", "bearer", "keyrelease"
    target = "/v1/feedback"
    hedgehog = "\U0001f994"
    reply = {"kind": "reply", "reason": "offensive", "reply": "The table at Mesa is booked for eight, under your name."}
    build = {"platform": "ios", "version": "1.0.0"}
    issue = {"kind": "issue", "text": "The chat stopped loading after I opened Settings.", "build": build}
    png = PNG_SIGNATURE + bytes.fromhex("0000000d49484452")
    jpeg = JPEG_START + bytes.fromhex("e000104a46494600")
    every_build = {
        "platform": "android",
        "version": "1.0.0",
        "native": "42",
        "os": "Android 15",
        "update": "0199b2c4-6f0e-7a1d-9c3e-5b8f2a1d4e6c",
        "commit": "d113a8dd",
    }

    post("decode-post-feedback-reply", "POST /v1/feedback reporting a reply with its reason and text, from an app with no proof (rule 113)", reply)
    for reason in FEEDBACK_REASONS[1:]:
        post(f"decode-post-feedback-reason-{reason}", f"A reply reported as {reason} (rule 113)", {**reply, "reason": reason})
    post("decode-post-feedback-reply-note", "A reply's report with the person's note (rule 113)", {**reply, "note": "None of this is true."})
    post("decode-post-feedback-issue", "An issue with its words and the app's platform and version, the only build members it needs (rule 114)",
         issue)
    post("decode-post-feedback-issue-every-member", "An issue with a category, a PNG screenshot and every build member (rule 114)",
         {**issue, "category": "today-things", "build": every_build, "screenshot": b64u(png)})
    post("decode-post-feedback-screenshot-jpeg", "An issue with a JPEG screenshot (rule 114)", {**issue, "screenshot": b64u(jpeg)})
    post("decode-post-feedback-screenshot-jpeg-start", "A screenshot of JPEG's three start bytes alone: the backend checks no more (rule 114)",
         {**issue, "screenshot": b64u(JPEG_START)})
    post("decode-post-feedback-text-white-space", "An issue whose words are white space alone, taken as they are: nothing is trimmed (rule 114)",
         {**issue, "text": "   "})

    # Each text at its most in code points, two of them outside the BMP, which UTF-16 counts twice; and one more.
    for name, base, high in [("reply", reply, 32000), ("note", reply, 1000), ("text", issue, 4000)]:
        post(f"decode-feedback-{name}-at-limit", f"A {name} of {high} code points, two of them outside the BMP, is accepted (rule 114)",
             {**base, name: "a" * (high - 2) + hedgehog * 2})
        post(f"decode-feedback-{name}-over-limit", f"A {name} of {high + 1} code points (rules 114 and 10.9)", {**base, name: "a" * (high - 1) + hedgehog * 2},
             "invalid_request", f"{name} breaks")
        post(f"decode-feedback-{name}-empty", f"An empty {name} (rules 114 and 10.9)", {**base, name: ""}, "invalid_request", f"{name} breaks")
        post(f"decode-feedback-{name}-nul", f"A {name} holding U+0000 (rules 114 and 10.9)", {**base, name: "before\x00after"}, "invalid_request",
             f"{name} breaks")
        post(f"decode-feedback-{name}-number", f"A number for the {name} (rules 114 and 10.9)", {**base, name: 7}, "invalid_request", f"{name} breaks")

    for name, body, what, because in [
        ("kind-unknown", {**issue, "kind": "praise"}, "a kind rule 113 doesn't list", "kind breaks"),
        ("no-kind", {"text": issue["text"], "build": build}, "no kind", "not exactly the listed members"),
        ("kind-upper", {**reply, "kind": "Reply"}, "a kind in capitals", "not exactly the listed members"),
        ("reason-unknown", {**reply, "reason": "spam"}, "a reason rule 113 doesn't list", "reason breaks"),
        ("no-reason", {"kind": "reply", "reply": reply["reply"]}, "a reply's report with no reason", "not exactly the listed members"),
        ("no-reply", {"kind": "reply", "reason": "harmful"}, "a reply's report without the reply", "not exactly the listed members"),
        ("reply-screenshot", {**reply, "screenshot": b64u(png)}, "a reply's report with a screenshot, which only an issue carries",
         "not exactly the listed members"),
        ("reply-text", {**reply, "text": "words"}, "a reply's report with an issue's text", "not exactly the listed members"),
        ("issue-reason", {**issue, "reason": "offensive"}, "an issue with a reason, which only a reply's report carries", "not exactly the listed members"),
        ("issue-note", {**issue, "note": "more"}, "an issue with a note", "not exactly the listed members"),
        ("no-text", {"kind": "issue", "build": build}, "an issue without words", "not exactly the listed members"),
        ("no-build", {"kind": "issue", "text": issue["text"]}, "an issue without the app's build", "not exactly the listed members"),
        ("extra-member", {**reply, "conversationId": "c1"}, "a member its table doesn't list", "not exactly the listed members"),
        ("category-upper", {**issue, "category": "Chat"}, "a category that isn't a name", "category breaks"),
        ("category-33", {**issue, "category": "a" * 33}, "a category of 33 characters", "category breaks"),
    ]:
        post(f"decode-body-post-feedback-{name}", f"A report with {what} (rules 113, 114 and 10.9)", body, "invalid_request", because)
    post("decode-post-feedback-category-32", "A category of 32 characters, a name's most (rule 114)", {**issue, "category": "a" * 32})

    for name, value, what in [
        ("not-map", "ios 1.0.0", "a build that isn't a map"),
        ("no-platform", {"version": "1.0.0"}, "a build with no platform"),
        ("no-version", {"platform": "ios"}, "a build with no version"),
        ("platform-upper", {**build, "platform": "iOS"}, "a platform that isn't a name"),
        ("version-empty", {**build, "version": ""}, "an empty version"),
        ("version-65", {**build, "version": "1" * 65}, "a version of 65 characters"),
        ("version-not-ascii", {**build, "version": "1.0 é"}, "a version with a letter outside ASCII"),
        ("version-tab", {**build, "version": "1.0\t"}, "a version with a tab"),
        ("os-65", {**build, "os": "o" * 65}, "an operating system of 65 characters"),
        ("commit-short", {**build, "commit": "d113a8"}, "a commit of 6 hexadecimal digits"),
        ("commit-long", {**build, "commit": "d" * 41}, "a commit of 41 hexadecimal digits"),
        ("commit-upper", {**build, "commit": "D113A8DD"}, "a commit in capitals"),
        ("member-unknown", {**build, "device": "iPhone"}, "a build member rule 114 doesn't list"),
    ]:
        post(f"decode-feedback-build-{name}", f"An issue with {what} (rules 114 and 10.9)", {**issue, "build": value}, "invalid_request", "build breaks")
    post("decode-feedback-build-limits", "Build members at their most: 64 printable characters and a commit of 40 digits (rule 114)",
         {**issue, "build": {**every_build, "version": "~" * 64, "native": " " * 64, "os": "o" * 64, "update": "u" * 64, "commit": "f" * 40}})
    post("decode-feedback-build-short", "Build members at their fewest: one character and a commit of 7 digits (rule 114)",
         {**issue, "build": {"platform": "w", "version": "1", "native": "1", "os": "o", "update": "u", "commit": "0" * 7}})

    for name, value, what in [
        ("empty", "", "a screenshot of no bytes"),
        ("standard-base64", "iVBO+w==", "a screenshot in standard base64"),
        ("gif", b64u(b"GIF89a\x01\x00\x01\x00"), "a GIF, neither a PNG nor a JPEG"),
        ("png-short", b64u(PNG_SIGNATURE[:7]), "the first 7 bytes of PNG's signature alone"),
        ("jpeg-short", b64u(JPEG_START[:2]), "the first 2 bytes of JPEG's start alone"),
        ("number", 7, "a number for the screenshot"),
    ]:
        post(f"decode-feedback-screenshot-{name}", f"An issue with {what} (rules 114 and 10.9)", {**issue, "screenshot": value}, "invalid_request",
             "screenshot breaks")
    # JPEG's start is three bytes, so its base64url runs straight into the zero bytes' that fill the screenshot to its size.
    shot = json_text({**issue, "screenshot": b64u(JPEG_START) + "$zeros"})
    add("decode-feedback-screenshot-at-limit", f"A screenshot of {SCREENSHOT_MAX} bytes is accepted (rule 114)", credentials=app, method="POST",
        target=target, body=shot, zeros=SCREENSHOT_MAX - len(JPEG_START))
    add("decode-feedback-screenshot-over-limit", f"A screenshot of {SCREENSHOT_MAX + 1} bytes (rules 114 and 10.9)", "invalid_request",
        "screenshot breaks", credentials=app, method="POST", target=target, body=shot, zeros=SCREENSHOT_MAX + 1 - len(JPEG_START))

    text = json_text(issue)
    add("decode-post-feedback-body-at-limit", "A report of exactly 6291456 bytes is accepted (rule 10.3)", credentials=app, method="POST",
        target=target, body=text, pad=6291456 - len(text))
    add("decode-post-feedback-body-over-limit", "A report of 6291457 bytes (rule 10.3)", "too_large", credentials=app, method="POST", target=target,
        body=text, pad=6291457 - len(text))
    add("decode-post-feedback-malformed", "A report that isn't JSON (rule 10.9)", "malformed", credentials=app, method="POST", target=target,
        body="offensive")
    add("decode-post-feedback-array", "A report that is a JSON array, not an object (rules 5 and 10.9)", "malformed", credentials=app,
        method="POST", target=target, body=json_text([reply]))
    post("decode-proof-on-post-feedback", "A report with Sylo-Proof: it takes none (rules 10.8, 85 and 113)", reply, "invalid_request", "a proof",
         proof=b64u(label("request proof", 250)))
    post("decode-intent-on-post-feedback", "A report from an app with Sylo-Intent (rule 10.8)", reply, "invalid_request", "an intent", intent=INTENT_ID)
    post("decode-activation-on-post-feedback", "A report with the activation's headers (rule 10.8)", reply, "invalid_request", "an activation header",
         activation=b64u(label("activation key", 105)))

    for name, credentials in [("edge", service), ("keyrelease", keyrelease)]:
        add(f"decode-caller-{name}-posts-feedback", f"A report from a {CALLERS[credentials]} caller: only apps send one (rule 10.5)",
            "caller_not_allowed", credentials=credentials, method="POST", target=target, body=json_text(reply))
    for name, credentials in [("none", "none"), ("both", "both")]:
        add(f"decode-credentials-{name}-post-feedback", f"A report with {name} of the credentials (rule 10.4)", "unauthenticated",
            credentials=credentials, method="POST", target=target, body=json_text(reply))
    add("decode-order-caller-before-body-feedback", "A report breaking its rules from the edge: the caller is checked first (rules 10.5 and 10.9)",
        "caller_not_allowed", credentials=service, method="POST", target=target, body=json_text({"kind": "praise"}))
    for name, method, path in [("get", "GET", target), ("put", "PUT", target), ("post-id", "POST", f"{target}/r1")]:
        add(f"decode-not-found-feedback-{name}", f"{method} on {path}: no route has it (rule 10.2)", "not_found", credentials=app, method=method,
            target=path)


def people_cases(cases: Cases) -> None:
    """People at the backend (rules 178 to 185), added in 1.50: blocks, a person report, the review page's routes, standing and the terms record."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    service, app, keyrelease, review = "signature", "bearer", "keyrelease", "review"
    proof = b64u(label("request proof", 250))
    account = b64u(label("blocked account", 32))
    report = b64u(label("person report", 16))
    blocks = f"/v1/blocks/{account}"

    # Blocks (rule 178).
    add("decode-put-block", "PUT /v1/blocks/{account} with a proof, from an app caller (rule 178)", credentials=app, method="PUT", target=blocks,
        proof=proof)
    add("decode-delete-block", "DELETE /v1/blocks/{account} with a proof, from an app caller (rule 178)", credentials=app, method="DELETE",
        target=blocks, proof=proof)
    add("decode-put-block-no-proof", "A block with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="PUT", target=blocks)
    add("decode-put-block-short-account", "A block of an account id of 31 bytes (rule 178)", "invalid_request", "path account", credentials=app,
        method="PUT", target=f"/v1/blocks/{b64u(label('blocked account', 31))}", proof=proof)
    add("decode-put-block-body", "A block with a body: the route takes none (rules 4 and 10.3)", "too_large", credentials=app, method="PUT",
        target=blocks, proof=proof, body="{}")
    add("decode-list-blocks", "GET /v1/blocks after an account, with a limit of 1000 (rule 178)", credentials=app, method="GET",
        target=f"/v1/blocks?after={account}&limit=1000")
    for name, query in [("limit-0", "limit=0"), ("limit-1001", "limit=1001"), ("after-short", f"after={account[:-1]}")]:
        add(f"decode-list-blocks-{name}", f"A block list with {query.split('=')[0]} out of its rules (rules 3 and 178)", "invalid_request", "query",
            credentials=app, method="GET", target=f"/v1/blocks?{query}")
    add("decode-list-blocks-proof", "A block list with Sylo-Proof: reads take none (rules 10.8 and 85)", "invalid_request", "a proof",
        credentials=app, method="GET", target="/v1/blocks", proof=proof)
    for name, credentials in [("edge", service), ("keyrelease", keyrelease), ("review", review)]:
        add(f"decode-caller-{name}-puts-block", f"A block from a {CALLERS[credentials]} caller: only apps block (rule 10.5)", "caller_not_allowed",
            credentials=credentials, method="PUT", target=blocks)

    # Standing and the terms record (rules 184 and 185).
    add("decode-get-standing", "GET /v1/standing from an app caller (rule 184)", credentials=app, method="GET", target="/v1/standing")
    add("decode-get-standing-query", "Standing with a query naming an account: it answers for the user alone (rules 3 and 184)", "invalid_request",
        "query", credentials=app, method="GET", target=f"/v1/standing?account={account}")
    add("decode-caller-edge-gets-standing", "Standing from the edge: no other caller reads it in this version (rules 10.5 and 184)",
        "caller_not_allowed", credentials=service, method="GET", target="/v1/standing")
    for version in ("2026-11-01", "2028-02-29", "2000-02-29"):
        add(f"decode-put-terms-{version}", f"PUT /v1/terms with the version {version} (rule 185)", credentials=app, method="PUT", target="/v1/terms",
            proof=proof, body=json_text({"version": version}))
    for name, version in [("feb-29-2026", "2026-02-29"), ("feb-29-1900", "1900-02-29"), ("month-13", "2026-13-01"), ("apr-31", "2026-04-31"),
                          ("one-digit-month", "2026-1-01"), ("time", "2026-11-01T00:00:00Z"), ("empty", ""), ("number", 20261101)]:
        add(f"decode-put-terms-{name}", f"A terms version that isn't a day written YYYY-MM-DD: {json.dumps(version)} (rule 185)", "invalid_request",
            "version breaks its rules", credentials=app, method="PUT", target="/v1/terms", proof=proof, body=json_text({"version": version}))
    add("decode-put-terms-text", "A terms record carrying the Terms' words: no word of them reaches the backend (rules 5 and 185)", "invalid_request",
        "not exactly the listed members", credentials=app, method="PUT", target="/v1/terms", proof=proof,
        body=json_text({"version": "2026-11-01", "text": "Terms"}))
    add("decode-put-terms-no-proof", "A terms record with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="PUT",
        target="/v1/terms", body=json_text({"version": "2026-11-01"}))
    add("decode-put-terms-over-limit", "A terms record of 257 bytes (rule 10.3)", "too_large", credentials=app, method="PUT", target="/v1/terms",
        proof=proof, body=json_text({"version": "2026-11-01"}), pad=257 - len(json_text({"version": "2026-11-01"})))

    # The AI consent record (rules 220 and 221).
    for version in ("2026-12-09", "2028-02-29"):
        add(f"decode-put-ai-consent-{version}", f"PUT /v1/ai-consent with the version {version} (rule 220)", credentials=app, method="PUT",
            target="/v1/ai-consent", proof=proof, body=json_text({"version": version}))
    for name, version in [("feb-29-2026", "2026-02-29"), ("month-13", "2026-13-01"), ("time", "2026-12-09T00:00:00Z"), ("number", 20261209)]:
        add(f"decode-put-ai-consent-{name}", f"An AI consent version that isn't a day written YYYY-MM-DD: {json.dumps(version)} (rule 220)",
            "invalid_request", "version breaks its rules", credentials=app, method="PUT", target="/v1/ai-consent", proof=proof,
            body=json_text({"version": version}))
    add("decode-put-ai-consent-text", "An AI consent record carrying the disclosure's words: no word of it reaches the backend (rules 5 and 220)",
        "invalid_request", "not exactly the listed members", credentials=app, method="PUT", target="/v1/ai-consent", proof=proof,
        body=json_text({"version": "2026-12-09", "text": "What is sent"}))
    add("decode-put-ai-consent-no-proof", "An AI consent record with no request proof (rules 85 and 86)", "proof_required", credentials=app,
        method="PUT", target="/v1/ai-consent", body=json_text({"version": "2026-12-09"}))
    add("decode-put-ai-consent-over-limit", "An AI consent record of 257 bytes (rule 10.3)", "too_large", credentials=app, method="PUT",
        target="/v1/ai-consent", proof=proof, body=json_text({"version": "2026-12-09"}), pad=257 - len(json_text({"version": "2026-12-09"})))
    add("decode-delete-ai-consent", "DELETE /v1/ai-consent: the person withdraws their yes (rule 221)", credentials=app, method="DELETE",
        target="/v1/ai-consent", proof=proof)
    add("decode-delete-ai-consent-no-proof", "A withdrawal with no request proof (rules 85 and 86)", "proof_required", credentials=app,
        method="DELETE", target="/v1/ai-consent")
    for name, credentials in [("edge", service), ("review", review)]:
        add(f"decode-caller-{name}-puts-ai-consent", f"An AI consent record from a {CALLERS[credentials]} caller: only apps record it (rule 10.5)",
            "caller_not_allowed", credentials=credentials, method="PUT", target="/v1/ai-consent", body=json_text({"version": "2026-12-09"}))

    # The review page's routes (rules 180 to 183).
    add("decode-list-reports", "GET /v1/ops/reports after a report, with a limit of 100, from the review page (rule 181)", credentials=review,
        method="GET", target=f"/v1/ops/reports?after={report}&limit=100")
    add("decode-list-reports-limit-101", "A queue page of 101 (rules 3 and 181)", "invalid_request", "query", credentials=review, method="GET",
        target="/v1/ops/reports?limit=101")
    for name, credentials in [("edge", service), ("keyrelease", keyrelease), ("app", app)]:
        add(f"decode-caller-{name}-lists-reports", f"The queue from a {CALLERS[credentials]} caller: only the review page reads it (rules 10.5 and 180)",
            "caller_not_allowed", credentials=credentials, method="GET", target="/v1/ops/reports")
    add("decode-caller-review-gets-bundle", "The review page's key on another route: it makes the review routes alone (rules 10.5 and 180)",
        "caller_not_allowed", credentials=review, method="GET", target="/v1/bundle")
    add("decode-caller-review-posts-feedback", "The review page's key on the report route (rules 10.5 and 180)", "caller_not_allowed",
        credentials=review, method="POST", target="/v1/feedback", body=json_text({"kind": "person"}))
    add("decode-intent-on-list-reports", "A review request with Sylo-Intent: its routes take none (rules 10.8 and 180)", "invalid_request",
        "an intent", credentials=review, method="GET", target="/v1/ops/reports", intent=INTENT_ID)
    review_target = f"/v1/ops/reports/{report}/review"
    for action in ("dismiss", "warn", "restrict", "escalate"):
        add(f"decode-post-review-{action}", f"A reviewer's {action} of a report (rule 182)", credentials=review, method="POST", target=review_target,
            body=json_text({"action": action, "reason": "spam", "reviewer": "reviewer@example.com"}))
    group = "g." + b64u(bytes([5]) * 16)
    add("decode-post-review-close", "A reviewer's close of a report's group, naming the group they saw (rule 242)", credentials=review, method="POST",
        target=review_target, body=json_text({"action": "close", "reason": "harassment", "reviewer": "reviewer@example.com", "chat": group}))
    for name, description, body in [
        ("close-no-chat", "A close that names no group (rule 242)", {"action": "close", "reason": "harassment", "reviewer": "r@x"}),
        ("close-direct-chat", "A close that names a direct chat (rule 242)",
         {"action": "close", "reason": "harassment", "reviewer": "r@x", "chat": "d." + "A" * 43}),
        ("warn-chat", "A warning that names a group: only close names one (rule 242)",
         {"action": "warn", "reason": "harassment", "reviewer": "r@x", "chat": group}),
    ]:
        add(f"decode-post-review-{name}", description, "invalid_request", None, credentials=review, method="POST", target=review_target,
            body=json_text(body))
    action = {"action": "warn", "reason": "self_harm", "reviewer": "r@x"}
    add("decode-post-review-note", "A review with the reviewer's own words of 1000 code points, and a reviewer of 3 (rule 182)", credentials=review,
        method="POST", target=review_target, body=json_text({**action, "note": "n" * 1000}))
    add("decode-post-review-reviewer-320", "A reviewer of 320 code points (rule 180)", credentials=review, method="POST", target=review_target,
        body=json_text({**action, "reviewer": "e" * 320}))
    for name, body in [
        ("action-ban", {**action, "action": "ban"}),
        ("action-lift", {**action, "action": "lift"}),
        ("reason-of-a-reply", {**action, "reason": "offensive"}),
        ("reviewer-2", {**action, "reviewer": "ab"}),
        ("reviewer-321", {**action, "reviewer": "e" * 321}),
        ("reviewer-newline", {**action, "reviewer": "a\nb@example.com"}),
        ("reviewer-del", {**action, "reviewer": "ab\u007fc"}),
        ("no-reviewer", {"action": "warn", "reason": "spam"}),
        ("note-1001", {**action, "note": "n" * 1001}),
        ("note-empty", {**action, "note": ""}),
        ("account", {**action, "account": account}),
    ]:
        add(f"decode-post-review-{name}", f"A review breaking its rules: {name.replace('-', ' ')} (rules 5, 180 and 182)", "invalid_request",
            "breaks its rules" if name != "account" and name != "no-reviewer" else "not exactly the listed members", credentials=review,
            method="POST", target=review_target, body=json_text(body))
    add("decode-post-review-report-id", "A review of a report id that isn't b64u of 16 bytes (rule 182)", "invalid_request", "path report",
        credentials=review, method="POST", target=f"/v1/ops/reports/{report[:-1]}/review", body=json_text(action))
    lift = f"/v1/ops/restrictions/{account}/lift"
    add("decode-post-lift", "A reviewer's lift of an account's restriction, with why (rule 183)", credentials=review, method="POST", target=lift,
        body=json_text({"reviewer": "reviewer@example.com", "note": "Appeal upheld."}))
    add("decode-post-lift-no-note", "A lift with no words of why (rule 183)", "invalid_request", "not exactly the listed members", credentials=review,
        method="POST", target=lift, body=json_text({"reviewer": "reviewer@example.com"}))
    add("decode-caller-app-lifts", "A lift from an app (rules 10.5 and 180)", "caller_not_allowed", credentials=app, method="POST", target=lift,
        body=json_text({"reviewer": "reviewer@example.com", "note": "x"}))

    # A person report (rules 114 and 179).
    person = {"kind": "person", "target": "person", "reason": "harassment", "account": account}

    def post(case_id: str, description: str, body: Value, error: str | None = None, because: str | None = None) -> None:
        add(case_id, description, error, because, credentials=app, method="POST", target="/v1/feedback", body=json_text(body))

    post("decode-person-report", "A person report with a target, a reason and an account (rule 179)", person)
    post("decode-person-report-note", "A person report with a note of 1000 code points (rules 114 and 179)", {**person, "note": "\U0001f994" * 1000})
    for target in PERSON_TARGETS:
        post(f"decode-person-report-target-{target.replace('_', '-')}", f"A person report about a {target.replace('_', ' ')} (rule 114)",
             {**person, "target": target})
    for reason in PERSON_REASONS:
        post(f"decode-person-report-reason-{reason.replace('_', '-')}", f"A person report for {reason.replace('_', ' ')} (rule 114)",
             {**person, "reason": reason})
    # Evidence (rule 208, from 1.74): 1 to 21 items with the reporter's okay. These bytes are no peer item: what an item is, the backend checks
    # after the request is decoded (`evidence_invalid`), so a case here says only that the request decodes.
    item = b64u(label("evidence item", 300))
    post("decode-person-report-evidence", "A person report with one evidence item and the reporter's okay (rule 208)", {**person, "evidence": [item], "okay": True})
    post("decode-person-report-evidence-21", "A person report with 21 evidence items and a note (rule 208)",
         {**person, "note": "See these.", "evidence": [b64u(label(f"evidence item {index}", 40 + index)) for index in range(21)], "okay": True})
    post("decode-person-report-evidence-twice", "The same item twice: the backend counts no item, and takes it as sent (rule 208)",
         {**person, "evidence": [item, item], "okay": True})
    for name, evidence in [("list", []), ("object", {}), ("text", "x"), ("null", None)]:
        post(f"decode-person-report-evidence-{name}", f"A person report holding evidence as {'an empty list' if name == 'list' else 'a ' + name if name != 'object' else 'an object'}, with okay: not 1 to 21 items (rule 208)",
             {**person, "evidence": evidence, "okay": True}, "invalid_request", "evidence breaks its rules")
    post("decode-person-report-evidence-first", "A person report holding evidence and a reason it doesn't list: no longer refused evidence_not_yet (rules 179 and 208)",
         {"kind": "person", "reason": "rude", "evidence": []}, "invalid_request", "evidence comes with okay")
    post("decode-person-report-evidence-no-okay", "Evidence without the reporter's okay (rule 208)", {**person, "evidence": [item]}, "invalid_request",
         "evidence comes with okay")
    post("decode-person-report-okay-no-evidence", "An okay with no evidence (rule 208)", {**person, "okay": True}, "invalid_request", "evidence comes with okay")
    for name, okay in [("false", False), ("one", 1), ("text", "true"), ("null", None)]:
        post(f"decode-person-report-okay-{name}", f"Evidence with an okay that isn't true: {json_text(okay)} (rule 208)", {**person, "evidence": [item], "okay": okay},
             "invalid_request", "okay breaks its rules")
    post("decode-person-report-evidence-22", "22 evidence items (rule 208)", {**person, "evidence": [item] * 22, "okay": True}, "invalid_request",
         "evidence breaks its rules")
    for name, evidence in [("empty-item", [""]), ("item-not-b64u", ["a+b="]), ("item-a-number", [7]), ("item-a-list", [[item]])]:
        post(f"decode-person-report-evidence-{name}", f"Evidence with {name.replace('-', ' ')} (rule 208)", {**person, "evidence": evidence, "okay": True},
             "invalid_request", "evidence breaks its rules")
    sized = {**person, "evidence": ["$zeros"], "okay": True}
    add("decode-person-report-evidence-item-at-limit", "An evidence item of 61424 bytes, a peer item's limit (rule 208)", credentials=app, method="POST",
        target="/v1/feedback", body=json_text(sized), zeros=EVIDENCE_ITEM_BYTES)
    add("decode-person-report-evidence-item-over-limit", "An evidence item of 61425 bytes (rule 208)", "invalid_request", "evidence breaks its rules",
        credentials=app, method="POST", target="/v1/feedback", body=json_text(sized), zeros=EVIDENCE_ITEM_BYTES + 1)
    # 17 items of 61424 bytes are 1044208, so an 18th of 4368 makes 1048576 together and one of 4369 a byte more.
    rest = EVIDENCE_BYTES - 17 * EVIDENCE_ITEM_BYTES
    for name, last, error in [("at-limit", rest, None), ("over-limit", rest + 1, "invalid_request")]:
        together = {**person, "evidence": ["$zeros"] * 17 + [b64u(bytes(last))], "okay": True}
        add(f"decode-person-report-evidence-total-{name}", f"18 evidence items of {17 * EVIDENCE_ITEM_BYTES + last} bytes together (rule 208)", error,
            "evidence breaks its rules" if error else None, credentials=app, method="POST", target="/v1/feedback", body=json_text(together),
            zeros=EVIDENCE_ITEM_BYTES)
    post("decode-reply-report-evidence", "A reply's report holding evidence: a member its kind doesn't list (rule 5)",
         {"kind": "reply", "reason": "other", "reply": "Hi", "evidence": []}, "invalid_request", "not exactly the listed members")
    post("decode-reply-report-evidence-okay", "A reply's report holding evidence and an okay: members its kind doesn't list (rule 5)",
         {"kind": "reply", "reason": "other", "reply": "Hi", "evidence": [item], "okay": True}, "invalid_request", "not exactly the listed members")
    for name, body in [
        ("note-1001", {**person, "note": "n" * 1001}),
        ("note-nul", {**person, "note": "stop\u0000"}),
        ("target-message", {**person, "target": "message"}),
        ("reason-of-a-reply", {**person, "reason": "offensive"}),
        ("account-31", {**person, "account": b64u(label("blocked account", 31))}),
        ("account-33", {**person, "account": b64u(label("blocked account", 33))}),
        ("no-account", {"kind": "person", "target": "person", "reason": "spam"}),
        ("text", {**person, "text": "words"}),
    ]:
        post(f"decode-person-report-{name}", f"A person report breaking its rules: {name.replace('-', ' ')} (rules 5 and 114)", body, "invalid_request",
             "breaks its rules" if name.startswith(("note", "target", "reason", "account")) else "not exactly the listed members")

    # Invites (rules 186 to 188): the id the inviter's device made, the kind and the lookup, the hash of the lookup key; a redemption's lookup key.
    # No member carries the secret or the MAC key, which never reach the backend (the people spec, rules 16 and 26).
    invite_id = b64u(label("invite id", 16))
    lookup = b64u(label("invite lookup", 32))
    lookup_key = b64u(label("invite lookup key", 32))
    # From 1.76 an invite carries the invite card's box (rule 186), and a redemption the join proof, the first id and the card's box (rule 188).
    box = b64u(label("invite card box", 200))
    invite = {"id": invite_id, "kind": "person", "lookup": lookup, "card": box}
    redemption = f"/v1/invites/{invite_id}/redemption"
    joined = {"lookup_key": lookup_key, "proof": b64u(label("join proof", 32)), "first": b64u(label("first id", 32)), "card": b64u(label("joiner box", 300))}
    add("decode-post-invite", "POST /v1/invites with an id, the kind person, a lookup and a card, with a proof (rule 186)", credentials=app,
        method="POST", target="/v1/invites", proof=proof, body=json_text(invite))
    for name, size in [("card-1", 1), ("card-1024", 1024)]:
        add(f"decode-post-invite-{name}", f"An invite with a card box of {size} bytes (rule 186)", credentials=app, method="POST", target="/v1/invites",
            proof=proof, body=json_text({**invite, "card": b64u(label("invite card box", size))}))
    standard = base64.b64encode(label("invite card box standard", 300)).decode()
    assert "+" in standard or "/" in standard or "=" in standard
    for name, card in [("card-1025", b64u(label("invite card box", 1025))), ("card-empty", ""), ("card-standard", standard)]:
        add(f"decode-post-invite-{name}", f"An invite breaking its rules: {name.replace('-', ' ')} (rules 5 and 186)", "invalid_request",
            "card breaks its rules", credentials=app, method="POST", target="/v1/invites", proof=proof, body=json_text({**invite, "card": card}))
    add("decode-post-invite-no-card", "An invite with no card: from 1.76 it is required (rules 5 and 186)", "invalid_request",
        "not exactly the listed members", credentials=app, method="POST", target="/v1/invites", proof=proof,
        body=json_text({"id": invite_id, "kind": "person", "lookup": lookup}))
    for name, body in [
        ("kind-group", {**invite, "kind": "group"}),
        ("id-15", {**invite, "id": b64u(label("invite id", 15))}),
        ("id-17", {**invite, "id": b64u(label("invite id", 17))}),
        ("lookup-31", {**invite, "lookup": b64u(label("invite lookup", 31))}),
    ]:
        add(f"decode-post-invite-{name}", f"An invite breaking its rules: {name.replace('-', ' ')} (rules 5 and 186)", "invalid_request",
            "breaks its rules", credentials=app, method="POST", target="/v1/invites", proof=proof, body=json_text(body))
    for name, extra in [("secret", {"secret": lookup}), ("mac-key", {"mac_key": lookup}), ("lookup-key", {"lookup_key": lookup_key})]:
        add(f"decode-post-invite-{name}", f"An invite carrying a {name.replace('-', ' ')}: it never reaches the backend (rules 5 and 186)",
            "invalid_request", "not exactly the listed members", credentials=app, method="POST", target="/v1/invites", proof=proof,
            body=json_text({**invite, **extra}))
    add("decode-post-invite-no-lookup", "An invite with no lookup (rules 5 and 186)", "invalid_request", "not exactly the listed members",
        credentials=app, method="POST", target="/v1/invites", proof=proof, body=json_text({"id": invite_id, "kind": "person", "card": box}))
    add("decode-post-invite-no-proof", "An invite with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="POST",
        target="/v1/invites", body=json_text(invite))
    add("decode-post-invite-over-limit", "An invite of 4097 bytes: from 1.76 the limit is 4096 (rule 10.3)", "too_large", credentials=app,
        method="POST", target="/v1/invites", proof=proof, body=json_text(invite), pad=4097 - len(json_text(invite)))
    add("decode-delete-invite", "DELETE /v1/invites/{invite} with a proof, from an app caller (rule 187)", credentials=app, method="DELETE",
        target=f"/v1/invites/{invite_id}", proof=proof)
    add("decode-delete-invite-short-id", "A cancel of an invite id of 15 bytes (rule 187)", "invalid_request", "path invite", credentials=app,
        method="DELETE", target=f"/v1/invites/{b64u(label('invite id', 15))}", proof=proof)
    add("decode-delete-invite-no-proof", "A cancel with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="DELETE",
        target=f"/v1/invites/{invite_id}")
    add("decode-list-invites", "GET /v1/invites after an invite, with a limit of 100 (rule 187)", credentials=app, method="GET",
        target=f"/v1/invites?after={invite_id}&limit=100")
    for name, query in [("limit-0", "limit=0"), ("limit-101", "limit=101"), ("after-short", f"after={invite_id[:-1]}")]:
        add(f"decode-list-invites-{name}", f"An invite list with {query.split('=')[0]} out of its rules (rules 3 and 187)", "invalid_request", "query",
            credentials=app, method="GET", target=f"/v1/invites?{query}")
    add("decode-post-redemption", "POST /v1/invites/{invite}/redemption with a lookup key, a join proof, a first id and a card, with a proof (rule 188)",
        credentials=app, method="POST", target=redemption, proof=proof, body=json_text(joined))
    for name, body in [("mac", {**joined, "mac": lookup}), ("lookup", {**joined, "lookup": lookup}), ("key-alone", {"lookup_key": lookup_key})]:
        add(f"decode-post-redemption-{name}", f"A redemption carrying {name.replace('-', ' ')}: it takes its four members alone (rules 5 and 188)",
            "invalid_request", "not exactly the listed members", credentials=app, method="POST", target=redemption, proof=proof, body=json_text(body))
    for member in ("lookup_key", "proof", "first", "card"):
        add(f"decode-post-redemption-without-{member.replace('_', '-')}", f"A redemption with no {member.replace('_', ' ')}: all four are required (rules 5 and 188)",
            "invalid_request", "not exactly the listed members", credentials=app, method="POST", target=redemption, proof=proof,
            body=json_text({key: value for key, value in joined.items() if key != member}))
    for member, size in [("proof", 31), ("proof", 33), ("first", 31), ("first", 33), ("card", 1025)]:
        add(f"decode-post-redemption-{member}-{size}", f"A redemption with a {member} of {size} bytes (rule 188)", "invalid_request",
            f"{member} breaks its rules", credentials=app, method="POST", target=redemption, proof=proof,
            body=json_text({**joined, member: b64u(label(f"redemption {member}", size))}))
    add("decode-post-redemption-key-31", "A redemption with a lookup key of 31 bytes (rule 188)", "invalid_request", "lookup_key breaks its rules",
        credentials=app, method="POST", target=redemption, proof=proof, body=json_text({**joined, "lookup_key": b64u(label("invite lookup key", 31))}))
    add("decode-post-redemption-over-limit", "A redemption of 4097 bytes (rule 10.3)", "too_large", credentials=app, method="POST", target=redemption,
        proof=proof, body=json_text(joined), pad=4097 - len(json_text(joined)))
    add("decode-post-redemption-no-proof", "A redemption with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="POST",
        target=redemption, body=json_text(joined))
    for name, credentials in [("edge", service), ("keyrelease", keyrelease), ("review", review)]:
        add(f"decode-caller-{name}-redeems", f"A redemption from a {CALLERS[credentials]} caller: only apps make and redeem invites (rule 10.5)",
            "caller_not_allowed", credentials=credentials, method="POST", target=redemption, body=json_text(joined))


def contacts_cases(cases: Cases) -> None:
    """Looks, "Not them", contacts and their cards (rules 229 to 233), added in 1.76: what each route takes. What they do is the backend's to test."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    service, app, keyrelease, review = "signature", "bearer", "keyrelease", "review"
    proof = b64u(label("request proof", 250))
    invite_id = b64u(label("invite id", 16))
    lookup_key = b64u(label("invite lookup key", 32))
    contact = b64u(label("contact account", 32))
    peek = f"/v1/invites/{invite_id}/peek"
    undo = f"/v1/invites/{invite_id}/undo"

    # `post_invite_peek` (rule 229): the lookup key and an optional `n`; no proof, and no other member.
    add("decode-post-invite-peek", "POST /v1/invites/{invite}/peek with a lookup key, from an app caller with no proof (rule 229)", credentials=app,
        method="POST", target=peek, body=json_text({"lookup_key": lookup_key}))
    for name, n in [("n-0", 0), ("n-max", MAX_U32)]:
        add(f"decode-post-invite-peek-{name}", f"A look with n at {n} (rules 204 and 229)", credentials=app, method="POST", target=peek,
            body=json_text({"lookup_key": lookup_key, "n": n}))
    add("decode-post-invite-peek-n-past", "A look with n past 4294967295 (rule 229)", "invalid_request", "n breaks its rules", credentials=app,
        method="POST", target=peek, body=json_text({"lookup_key": lookup_key, "n": MAX_U32 + 1}))
    add("decode-post-invite-peek-proof-member", "A look carrying a proof member: it takes the lookup key and n alone (rules 5 and 229)",
        "invalid_request", "not exactly the listed members", credentials=app, method="POST", target=peek,
        body=json_text({"lookup_key": lookup_key, "proof": b64u(label("join proof", 32))}))
    add("decode-post-invite-peek-sylo-proof", "A look with Sylo-Proof: it writes nothing and takes none (rules 10.8 and 229)", "invalid_request",
        "a proof", credentials=app, method="POST", target=peek, proof=proof, body=json_text({"lookup_key": lookup_key}))
    for name, credentials in [("edge", service), ("keyrelease", keyrelease), ("review", review)]:
        add(f"decode-caller-{name}-peeks", f"A look from a {CALLERS[credentials]} caller: only apps look (rule 10.5)", "caller_not_allowed",
            credentials=credentials, method="POST", target=peek, body=json_text({"lookup_key": lookup_key}))

    # `post_invite_undo` (rule 230): no body, with a proof.
    add("decode-post-invite-undo", "POST /v1/invites/{invite}/undo with a proof, from an app caller (rule 230)", credentials=app, method="POST",
        target=undo, proof=proof)
    add("decode-post-invite-undo-body", "An undo with a body: the route takes none (rules 4 and 10.3)", "too_large", credentials=app, method="POST",
        target=undo, proof=proof, body="{}")
    add("decode-post-invite-undo-no-proof", "An undo with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="POST",
        target=undo)
    add("decode-post-invite-undo-short-id", "An undo of an invite id of 15 bytes (rule 230)", "invalid_request", "path invite", credentials=app,
        method="POST", target=f"/v1/invites/{b64u(label('invite id', 15))}/undo", proof=proof)

    # `list_redemptions` (rule 231) and `list_contacts` (rule 232): `after` and `limit` at and past their bounds.
    for route, path, after, top in [("redemptions", "/v1/invites/redeemed", invite_id, 100), ("contacts", "/v1/contacts", contact, 1000)]:
        rule = "231" if route == "redemptions" else "232"
        add(f"decode-list-{route}", f"GET {path} after an id, with a limit of {top} (rule {rule})", credentials=app, method="GET",
            target=f"{path}?after={after}&limit={top}")
        add(f"decode-list-{route}-limit-1", f"GET {path} with a limit of 1 (rule {rule})", credentials=app, method="GET", target=f"{path}?limit=1")
        for name, query in [("limit-0", "limit=0"), (f"limit-{top + 1}", f"limit={top + 1}"), ("after-short", f"after={after[:-1]}")]:
            add(f"decode-list-{route}-{name}", f"A list of {route} with {query.split('=')[0]} out of its rules (rules 3 and {rule})", "invalid_request",
                "query", credentials=app, method="GET", target=f"{path}?{query}")

    # `delete_contact` (rule 232): an account id, with a proof.
    add("decode-delete-contact", "DELETE /v1/contacts/{account} with a proof, from an app caller (rule 232)", credentials=app, method="DELETE",
        target=f"/v1/contacts/{contact}", proof=proof)
    add("decode-delete-contact-short-account", "A contact delete of an account id of 31 bytes (rule 232)", "invalid_request", "path account",
        credentials=app, method="DELETE", target=f"/v1/contacts/{b64u(label('contact account', 31))}", proof=proof)
    add("decode-delete-contact-no-proof", "A contact delete with no request proof (rules 85 and 86)", "proof_required", credentials=app,
        method="DELETE", target=f"/v1/contacts/{contact}")

    # `put_contact_cards` (rule 233): 1 to 100 entries, each `to`, `rev` and `card`; no `to` twice.
    def entry(index: int, **more: Value) -> dict[str, Value]:
        return {"to": b64u(label(f"card reader {index}", 32)), "rev": 1, "card": b64u(label(f"contact box {index}", 64)), **more}

    def put(case_id: str, description: str, cards_value: Value, error: str | None = None, because: str | None = None) -> None:
        add(case_id, description, error, because, credentials=app, method="PUT", target="/v1/contact-cards", proof=proof,
            body=json_text({"cards": cards_value}))

    put("decode-put-contact-cards", "PUT /v1/contact-cards with one entry, with a proof (rule 233)", [entry(0)])
    put("decode-put-contact-cards-100", "A card put with 100 entries (rule 233)", [entry(index) for index in range(100)])
    put("decode-put-contact-cards-rev-max", "A card put with a rev of 4294967295 and a box of 1024 bytes (rule 233)",
        [entry(0, rev=MAX_U32, card=b64u(label("contact box", 1024)))])
    put("decode-put-contact-cards-0", "A card put with no entries (rule 233)", [], "invalid_request", "1 to 100 entries")
    put("decode-put-contact-cards-101", "A card put with 101 entries (rule 233)", [entry(index) for index in range(101)], "invalid_request",
        "1 to 100 entries")
    put("decode-put-contact-cards-to-twice", "A card put naming one reader twice (rule 233)", [entry(0), entry(0, rev=2)], "invalid_request",
        "a to that comes twice")
    for name, more in [("rev-0", {"rev": 0}), ("rev-past", {"rev": MAX_U32 + 1}), ("card-1025", {"card": b64u(label("contact box", 1025))}),
                       ("to-31", {"to": b64u(label("card reader", 31))})]:
        put(f"decode-put-contact-cards-{name}", f"A card put breaking its rules: {name.replace('-', ' ')} (rules 5 and 233)", [entry(0, **more)],
            "invalid_request", "breaks its rules")
    put("decode-put-contact-cards-member", "A card entry with a member it doesn't list (rules 5 and 233)", [{**entry(0), "seq": 1}], "invalid_request",
        "not exactly the listed members")
    add("decode-put-contact-cards-no-proof", "A card put with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="PUT",
        target="/v1/contact-cards", body=json_text({"cards": [entry(0)]}))

    # `list_contact_cards` (rule 233): `after`, a seq, and `limit`; no other query member.
    for name, query in [("after-0", "after=0&limit=1"), ("after-max", f"after={MAX_INT}&limit=100")]:
        add(f"decode-list-contact-cards-{name}", f"GET /v1/contact-cards with {query.replace('&', ' and ')} (rule 233)", credentials=app, method="GET",
            target=f"/v1/contact-cards?{query}")
    for name, query in [("after-past", f"after={MAX_INT + 1}"), ("limit-0", "limit=0"), ("limit-101", "limit=101"), ("since", "since=0")]:
        add(f"decode-list-contact-cards-{name}", f"A card list with {query.split('=')[0]} out of its rules (rules 3 and 233)", "invalid_request", "query",
            credentials=app, method="GET", target=f"/v1/contact-cards?{query}")

    # `put_contact_photos` (rule 235), added in 1.77: 1 to 25 entries, each `to`, `rev` and `photo`; no `to` twice.
    def photo(index: int, **more: Value) -> dict[str, Value]:
        return {"to": b64u(label(f"photo reader {index}", 32)), "rev": 1, "photo": b64u(label(f"photo box {index}", 64)), **more}

    def put_photos(case_id: str, description: str, photos_value: Value, error: str | None = None, because: str | None = None) -> None:
        add(case_id, description, error, because, credentials=app, method="PUT", target="/v1/contact-photos", proof=proof,
            body=json_text({"photos": photos_value}))

    put_photos("decode-put-contact-photos", "PUT /v1/contact-photos with one entry, with a proof (rule 235)", [photo(0)])
    put_photos("decode-put-contact-photos-25", "A photo put with 25 entries (rule 235)", [photo(index) for index in range(25)])
    put_photos("decode-put-contact-photos-rev-max", "A photo put with a rev of 4294967295 and a box of 16896 bytes (rule 235)",
               [photo(0, rev=MAX_U32, photo=b64u(label("photo box", 16896)))])
    put_photos("decode-put-contact-photos-0", "A photo put with no entries (rule 235)", [], "invalid_request", "1 to 25 entries")
    put_photos("decode-put-contact-photos-26", "A photo put with 26 entries (rule 235)", [photo(index) for index in range(26)], "invalid_request",
               "1 to 25 entries")
    put_photos("decode-put-contact-photos-to-twice", "A photo put naming one reader twice (rule 235)", [photo(0), photo(0, rev=2)], "invalid_request",
               "a to that comes twice")
    for name, more in [("rev-0", {"rev": 0}), ("rev-past", {"rev": MAX_U32 + 1}), ("photo-16897", {"photo": b64u(label("photo box", 16897))})]:
        put_photos(f"decode-put-contact-photos-{name}", f"A photo put breaking its rules: {name.replace('-', ' ')} (rules 5 and 235)",
                   [photo(0, **more)], "invalid_request", "breaks its rules")
    add("decode-put-contact-photos-no-proof", "A photo put with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="PUT",
        target="/v1/contact-photos", body=json_text({"photos": [photo(0)]}))

    # `list_contact_photos` (rule 235): `after`, a seq, and `limit`; no other query member.
    for name, query in [("after-0", "after=0&limit=1"), ("after-max", f"after={MAX_INT}&limit=25")]:
        add(f"decode-list-contact-photos-{name}", f"GET /v1/contact-photos with {query.replace('&', ' and ')} (rule 235)", credentials=app,
            method="GET", target=f"/v1/contact-photos?{query}")
    for name, query in [("after-past", f"after={MAX_INT + 1}"), ("limit-0", "limit=0"), ("limit-26", "limit=26"), ("since", "since=0")]:
        add(f"decode-list-contact-photos-{name}", f"A photo list with {query.split('=')[0]} out of its rules (rules 3 and 235)", "invalid_request",
            "query", credentials=app, method="GET", target=f"/v1/contact-photos?{query}")


def deletion_cases(cases: Cases) -> None:
    """Deleting an account (rules 117 to 120), added in 1.4: a request and a cancel with no body and a proof, and the deletion read."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    service, app, keyrelease = "signature", "bearer", "keyrelease"
    proof = b64u(label("request proof", 250))
    target = "/v1/deletion"

    add("decode-post-deletion", "POST /v1/deletion with no body, from an app caller with its proof (rule 118)", credentials=app, method="POST",
        target=target, proof=proof)
    add("decode-delete-deletion", "DELETE /v1/deletion with no body, from an app caller with its proof (rule 119)", credentials=app,
        method="DELETE", target=target, proof=proof)
    add("decode-get-deletion", "GET /v1/deletion from an app caller, with no proof: a read takes none (rules 85 and 120)", credentials=app,
        method="GET", target=target)
    add("decode-proof-required-post-deletion", "An app's deletion request without Sylo-Proof (rules 85, 86.1 and 118)", "proof_required",
        credentials=app, method="POST", target=target)
    add("decode-proof-required-delete-deletion", "An app's cancel of a deletion without Sylo-Proof (rules 85, 86.1 and 119)", "proof_required",
        credentials=app, method="DELETE", target=target)
    add("decode-proof-on-get-deletion", "A deletion read with Sylo-Proof: a read takes none (rules 10.8 and 85)", "invalid_request",
        "a proof where none is taken", credentials=app, method="GET", target=target, proof=proof)
    add("decode-post-deletion-body", "A deletion request with a body: the route takes none, so its limit is 0 (rules 4 and 10.3)", "too_large",
        credentials=app, method="POST", target=target, body="{}", proof=proof)
    add("decode-delete-deletion-body", "A cancel of a deletion with a body of one byte (rules 4 and 10.3)", "too_large", credentials=app,
        method="DELETE", target=target, body=" ", proof=proof)
    add("decode-query-deletion", "A deletion request with a query the route doesn't list (rule 3)", "invalid_request", "query", credentials=app,
        method="POST", target=f"{target}?now=1", proof=proof)
    add("decode-intent-on-post-deletion", "An app's deletion request with Sylo-Intent: app requests take none (rule 10.8)", "invalid_request",
        "an intent", credentials=app, method="POST", target=target, proof=proof, intent=INTENT_ID)
    add("decode-proof-format-post-deletion", "A deletion request whose Sylo-Proof isn't base64url (rule 10.8)", "invalid_request",
        "proof breaks its format", credentials=app, method="POST", target=target, proof="not+base64")
    for name, credentials, method in [
        ("edge-deletes-account", service, "POST"),
        ("edge-cancels-deletion", service, "DELETE"),
        ("edge-reads-deletion", service, "GET"),
        ("keyrelease-deletes-account", keyrelease, "POST"),
        ("keyrelease-reads-deletion", keyrelease, "GET"),
    ]:
        add(f"decode-caller-{name}", f"The route doesn't take a {CALLERS[credentials]} caller (rules 10.5 and 117)", "caller_not_allowed",
            credentials=credentials, method=method, target=target)
    add("decode-not-found-put-deletion", "PUT on /v1/deletion: a deletion is asked for with POST (rule 10.2)", "not_found", credentials=app,
        method="PUT", target=target, proof=proof)
    add("decode-not-found-deletion-id", "A deletion has no id of its own: one per user (rule 10.2)", "not_found", credentials=app, method="GET",
        target=f"{target}/{b64u(label('deletion', 16))}")
    add("decode-credentials-deletion-both", "A deletion request with a session token and a service signature: both credentials (rule 10.4)",
        "unauthenticated", credentials="both", method="POST", target=target, proof=proof)


def join_notice_cases(cases: Cases) -> None:
    """The join notice (rules 154 to 156), added in 1.18: an ask with no body and no proof, and the read of the newest ask."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    service, app, keyrelease = "signature", "bearer", "keyrelease"
    proof = b64u(label("request proof", 250))
    target = "/v1/join-notice"

    add("decode-post-join-notice", "POST /v1/join-notice with no body and no proof, from an app caller (rule 154)", credentials=app, method="POST",
        target=target)
    add("decode-get-join-notice", "GET /v1/join-notice from an app caller (rule 154)", credentials=app, method="GET", target=target)
    add("decode-proof-on-post-join-notice", "A join notice with Sylo-Proof: the asking device has no key a head lists, so the route takes none "
        "(rules 10.8 and 154)", "invalid_request", "a proof where none is taken", credentials=app, method="POST", target=target, proof=proof)
    add("decode-post-join-notice-body", "A join notice with a body: the route takes none, so its limit is 0 (rules 4 and 10.3)", "too_large",
        credentials=app, method="POST", target=target, body="{}")
    add("decode-query-join-notice", "A join notice with a query the route doesn't list (rule 3)", "invalid_request", "query", credentials=app,
        method="POST", target=f"{target}?pairing=x")
    add("decode-joiner-join-notice", "A join notice with no credential: a joiner's request goes to the pairing routes alone (rules 10.4 and 127)",
        "unauthenticated", credentials="none", method="POST", target=target)
    for name, credentials, method in [
        ("edge-asks-devices", service, "POST"),
        ("edge-reads-join-notice", service, "GET"),
        ("keyrelease-asks-devices", keyrelease, "POST"),
    ]:
        add(f"decode-caller-{name}", f"The route doesn't take a {CALLERS[credentials]} caller (rules 10.5 and 154)", "caller_not_allowed",
            credentials=credentials, method=method, target=target)
    add("decode-not-found-put-join-notice", "PUT on /v1/join-notice: an ask is made with POST (rule 10.2)", "not_found", credentials=app,
        method="PUT", target=target)


def person_record_cases(cases: Cases) -> None:
    """The person record (rules 203 to 207 and 209, and rule 22's `line` and `card`), added in 1.54. Rule 208's cases come with its code."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    service, app, keyrelease, review = "signature", "bearer", "keyrelease", "review"
    proof = b64u(label("request proof", 250))
    account = b64u(label("person account", 32))
    card = {"card": b64u(label("peer card", 239))}
    statement = {"statement": b64u(label("line statement", 429))}
    person = f"/v1/people/{account}"
    cards = f"/v1/ops/people/{account}/cards"

    # `put_card` (rule 203).
    add("decode-put-card", "PUT /v1/people/card with a card and a proof, from an app caller (rule 203)", credentials=app, method="PUT",
        target="/v1/people/card", proof=proof, body=json_text(card))
    add("decode-put-card-no-proof", "A card with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="PUT",
        target="/v1/people/card", body=json_text(card))
    add("decode-put-card-4096", "A card of 4096 bytes, the most a peer card is (rule 203)", credentials=app, method="PUT", target="/v1/people/card",
        proof=proof, body='{"card":"$zeros"}', zeros=4096)
    add("decode-put-card-4097", "A card of 4097 bytes (rule 203)", "invalid_request", "card breaks its rules", credentials=app, method="PUT",
        target="/v1/people/card", proof=proof, body='{"card":"$zeros"}', zeros=4097)
    add("decode-put-card-empty", "A card of no bytes (rule 203)", "invalid_request", "card breaks its rules", credentials=app, method="PUT",
        target="/v1/people/card", proof=proof, body=json_text({"card": ""}))
    add("decode-put-card-over-limit", "A card body of 8193 bytes (rule 10.3)", "too_large", credentials=app, method="PUT", target="/v1/people/card",
        proof=proof, body=json_text(card), pad=8193 - len(json_text(card)))
    add("decode-put-card-epoch", "A card body that names an epoch beside the card: the card says its own (rules 5 and 203)", "invalid_request",
        "not exactly the listed members", credentials=app, method="PUT", target="/v1/people/card", proof=proof, body=json_text({**card, "epoch": 2}))
    for name, credentials in [("edge", service), ("keyrelease", keyrelease), ("review", review)]:
        add(f"decode-caller-{name}-puts-card", f"A card from a {CALLERS[credentials]} caller: only apps send one (rule 10.5)", "caller_not_allowed",
            credentials=credentials, method="PUT", target="/v1/people/card", body=json_text(card))

    # `put_line` (rule 209).
    add("decode-put-line", "PUT /v1/people/line with one statement and a proof, from an app caller (rule 209)", credentials=app, method="PUT",
        target="/v1/people/line", proof=proof, body=json_text(statement))
    add("decode-put-line-none", "A line body with no statement (rules 5 and 209)", "invalid_request", "not exactly the listed members",
        credentials=app, method="PUT", target="/v1/people/line", proof=proof, body="{}")
    add("decode-put-line-2048", "A statement of 2048 bytes, the most a line statement is (rule 209)", credentials=app, method="PUT",
        target="/v1/people/line", proof=proof, body='{"statement":"$zeros"}', zeros=2048)
    add("decode-put-line-2049", "A statement of 2049 bytes (rule 209)", "invalid_request", "statement breaks its rules", credentials=app,
        method="PUT", target="/v1/people/line", proof=proof, body='{"statement":"$zeros"}', zeros=2049)
    add("decode-put-line-no-proof", "A statement with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="PUT",
        target="/v1/people/line", body=json_text(statement))
    add("decode-put-line-two", "Two statements in an array: `put_line` takes one first statement (rule 209)", "invalid_request",
        "statement breaks its rules", credentials=app, method="PUT", target="/v1/people/line", proof=proof,
        body=json_text({"statement": [statement["statement"], statement["statement"]]}))
    add("decode-put-line-over-limit", "A line body of 4097 bytes (rule 10.3)", "too_large", credentials=app, method="PUT", target="/v1/people/line",
        proof=proof, body=json_text(statement), pad=4097 - len(json_text(statement)))
    add("decode-caller-edge-puts-line", "A statement from the edge: only apps send one (rule 10.5)", "caller_not_allowed", credentials=service,
        method="PUT", target="/v1/people/line", body=json_text(statement))

    # `put_talk_card` (rule 236, change `chats`).
    talk = {"card": b64u(label("talk card", 283))}
    add("decode-put-talk-card", "PUT /v1/people/talk-card with a card and a proof, from an app caller (rule 236)", credentials=app, method="PUT",
        target="/v1/people/talk-card", proof=proof, body=json_text(talk))
    add("decode-put-talk-card-no-proof", "A talk card with no request proof (rules 85 and 86)", "proof_required", credentials=app, method="PUT",
        target="/v1/people/talk-card", body=json_text(talk))
    add("decode-put-talk-card-2048", "A talk card of 2048 bytes, the most one is (rule 236)", credentials=app, method="PUT",
        target="/v1/people/talk-card", proof=proof, body='{"card":"$zeros"}', zeros=2048)
    add("decode-put-talk-card-2049", "A talk card of 2049 bytes (rule 236)", "invalid_request", "card breaks its rules", credentials=app, method="PUT",
        target="/v1/people/talk-card", proof=proof, body='{"card":"$zeros"}', zeros=2049)
    add("decode-put-talk-card-empty", "A talk card of no bytes (rule 236)", "invalid_request", "card breaks its rules", credentials=app, method="PUT",
        target="/v1/people/talk-card", proof=proof, body=json_text({"card": ""}))
    add("decode-put-talk-card-over-limit", "A talk card body of 4097 bytes (rule 10.3)", "too_large", credentials=app, method="PUT",
        target="/v1/people/talk-card", proof=proof, body=json_text(talk), pad=4097 - len(json_text(talk)))
    add("decode-put-talk-card-n", "A talk card body that names a number beside the card: the card says its own (rules 5 and 236)", "invalid_request",
        "not exactly the listed members", credentials=app, method="PUT", target="/v1/people/talk-card", proof=proof, body=json_text({**talk, "n": 1}))
    for name, credentials in [("edge", service), ("keyrelease", keyrelease), ("review", review)]:
        add(f"decode-caller-{name}-puts-talk-card", f"A talk card from a {CALLERS[credentials]} caller: only apps send one (rule 10.5)", "caller_not_allowed",
            credentials=credentials, method="PUT", target="/v1/people/talk-card", body=json_text(talk))

    # `get_person` (rule 204).
    add("decode-get-person", "GET /v1/people/{account} from an app caller, with no pinned number (rule 204)", credentials=app, method="GET",
        target=person)
    add("decode-get-person-edge", "GET /v1/people/{account} from the edge, which takes no intent (rule 204)", credentials=service, method="GET",
        target=person)
    add("decode-get-person-n-0", "A person record from statement 0 on (rule 204)", credentials=app, method="GET", target=f"{person}?n=0")
    add("decode-get-person-n-max", "A person record from statement 4294967295 on (rule 204)", credentials=app, method="GET",
        target=f"{person}?n=4294967295")
    for name, query in [("past", "n=4294967296"), ("negative", "n=-1"), ("text", "n=first"), ("leading-zero", "n=01"), ("limit", "limit=10")]:
        add(f"decode-get-person-n-{name}", f"A person record with the query {query} (rules 3 and 204)", "invalid_request", "query", credentials=app,
            method="GET", target=f"{person}?{query}")
    add("decode-get-person-short-account", "A person record of an account id a byte short (rule 204)", "invalid_request", "path account",
        credentials=app, method="GET", target=f"/v1/people/{b64u(label('person account', 31))}")
    add("decode-get-person-intent", "A person record asked with Sylo-Intent: the route takes none (rules 10.8 and 204)", "invalid_request",
        "an intent", credentials=service, method="GET", target=person, intent=INTENT_ID)
    add("decode-get-person-proof", "A person record asked with Sylo-Proof: reads take none (rules 10.8 and 85)", "invalid_request", "a proof",
        credentials=app, method="GET", target=person, proof=proof)
    for name, credentials in [("keyrelease", keyrelease), ("review", review)]:
        add(f"decode-caller-{name}-gets-person", f"A person record from a {CALLERS[credentials]} caller (rules 10.5 and 204)", "caller_not_allowed",
            credentials=credentials, method="GET", target=person)

    # `get_people_self` (rule 207).
    add("decode-get-people-self", "GET /v1/people/self from the edge, for the account it names (rule 207)", credentials=service, method="GET",
        target="/v1/people/self")
    for name, credentials in [("app", app), ("keyrelease", keyrelease), ("review", review)]:
        add(f"decode-caller-{name}-gets-people-self", f"A Sylo's own read from a {CALLERS[credentials]} caller: the edge's alone (rules 10.5 and 207)",
            "caller_not_allowed", credentials=credentials, method="GET", target="/v1/people/self")
    add("decode-get-people-self-intent", "A Sylo's own read with Sylo-Intent: it takes none (rules 10.8 and 207)", "invalid_request", "an intent",
        credentials=service, method="GET", target="/v1/people/self", intent=INTENT_ID)
    add("decode-get-people-self-query", "A Sylo's own read naming an account in a query: it names no other account (rules 3 and 207)",
        "invalid_request", "query", credentials=service, method="GET", target=f"/v1/people/self?account={account}")

    # `list_cards` (rule 205).
    add("decode-list-cards", "GET /v1/ops/people/{account}/cards below an epoch, with a limit of 100, from the review page (rule 205)",
        credentials=review, method="GET", target=f"{cards}?before=7&limit=100")
    add("decode-list-cards-limit-1", "A card history page of 1 (rule 205)", credentials=review, method="GET", target=f"{cards}?limit=1")
    add("decode-list-cards-seq", "A card history going on inside an epoch: below the card a page ended at (rule 205, version 1.55)",
        credentials=review, method="GET", target=f"{cards}?before=7&seq=41&limit=2")
    for name, query in [("limit-0", "limit=0"), ("limit-101", "limit=101"), ("before-past", "before=4294967296"), ("seq-0", "before=7&seq=0"),
                        ("seq-text", "before=7&seq=x")]:
        add(f"decode-list-cards-{name}", f"A card history with the query {query} (rules 3 and 205)", "invalid_request", "query", credentials=review,
            method="GET", target=f"{cards}?{query}")
    for name, credentials in [("edge", service), ("keyrelease", keyrelease), ("app", app)]:
        add(f"decode-caller-{name}-lists-cards", f"The card history from a {CALLERS[credentials]} caller: the review page's alone (rules 10.5 and 205)",
            "caller_not_allowed", credentials=credentials, method="GET", target=cards)

    # `get_evidence` (rule 208, from 1.74).
    report = b64u(label("person report", 16))
    evidence = f"/v1/ops/reports/{report}/evidence"
    named = b64u("reviewer@example.com".encode())
    short_name, long_name = b64u("r\u00e9x".encode()), b64u(("\u00e9" * 320).encode())
    read = f"{evidence}?reviewer={named}"
    add("decode-get-evidence", "GET /v1/ops/reports/{report}/evidence from the review page, naming the reviewer (rule 208)", credentials=review,
        method="GET", target=read)
    add("decode-get-evidence-reviewer-3", "A reviewer of 3 code points, one of them not ASCII (rule 208)", credentials=review, method="GET",
        target=f"{evidence}?reviewer={short_name}")
    add("decode-get-evidence-reviewer-320", "A reviewer of 320 code points (rule 208)", credentials=review, method="GET",
        target=f"{evidence}?reviewer={long_name}")
    add("decode-get-evidence-report-id", "The evidence of a report id that isn't b64u of 16 bytes (rule 208)", "invalid_request", "path report",
        credentials=review, method="GET", target=f"/v1/ops/reports/{report[:-1]}/evidence?reviewer={named}")
    add("decode-get-evidence-no-reviewer", "The evidence asked with no reviewer: the route requires one (rules 3 and 208)", "invalid_request",
        "query reviewer missing", credentials=review, method="GET", target=evidence)
    add("decode-get-evidence-query", "The evidence asked with a member the route doesn't list (rules 3 and 208)", "invalid_request", "query limit",
        credentials=review, method="GET", target=f"{read}&limit=1")
    add("decode-get-evidence-reviewer-twice", "The reviewer named twice (rules 3 and 208)", "invalid_request", "query reviewer", credentials=review,
        method="GET", target=f"{read}&reviewer={named}")
    for name, text, why in [
        ("plain", "reviewer", "its words as they are, not b64u: 6 bytes that aren't UTF-8"),
        ("non-canonical", named[:-1] + "1", "b64u that isn't canonical"),
        ("not-utf8", b64u(b"r\xc3x"), "bytes that aren't UTF-8"),
        ("short", b64u(b"ab"), "2 code points"),
        ("long", b64u(("\u00e9" * 321).encode()), "321 code points"),
        ("control", b64u(b"a\nb@example.com"), "a new line"),
        ("del", b64u(b"ab\x7fc"), "a DEL"),
    ]:
        add(f"decode-get-evidence-reviewer-{name}", f"A reviewer with {why} (rules 3 and 208)", "invalid_request", "query reviewer value",
            credentials=review, method="GET", target=f"{evidence}?reviewer={text}")
    add("decode-get-evidence-post", "A POST to a report's evidence: no route (rule 10.2)", "not_found", credentials=review, method="POST", target=read,
        body=json_text({}))
    for name, credentials in [("edge", service), ("keyrelease", keyrelease), ("app", app)]:
        add(f"decode-caller-{name}-gets-evidence", f"A report's evidence from a {CALLERS[credentials]} caller: the review page's alone (rules 10.5 and 208)",
            "caller_not_allowed", credentials=credentials, method="GET", target=read)

    # `post_bundle_head` with `line` and `card` (rule 22).
    head = b64u(label("bundle head", 1204))
    both = {"head": head, "line": statement["statement"], "card": card["card"]}
    add("decode-post-bundle-head-line-card", "A head with the line statement that states it and a card (rule 22, version 1.54)", credentials=app,
        method="POST", target="/v1/bundle", body=json_text(both))
    add("decode-post-bundle-head-line", "A head with its line statement alone (rule 22)", credentials=app, method="POST", target="/v1/bundle",
        body=json_text({"head": head, "line": statement["statement"]}))
    add("decode-post-bundle-head-card", "A head with a card alone (rule 22)", credentials=app, method="POST", target="/v1/bundle",
        body=json_text({"head": head, "card": card["card"]}))
    add("decode-post-bundle-head-line-2049", "A head with a line statement of 2049 bytes (rule 22)", "invalid_request", "line breaks its rules",
        credentials=app, method="POST", target="/v1/bundle", body=json_text({"head": head, "line": b64u(bytes(2049))}))
    add("decode-post-bundle-head-card-4097", "A head with a card of 4097 bytes (rule 22)", "invalid_request", "card breaks its rules",
        credentials=app, method="POST", target="/v1/bundle", body=json_text({"head": head, "card": b64u(bytes(4097))}))
    add("decode-post-bundle-head-lines", "A head with two statements in an array: a head has exactly one (rule 22)", "invalid_request",
        "line breaks its rules", credentials=app, method="POST", target="/v1/bundle",
        body=json_text({"head": head, "line": [statement["statement"]]}))


def edge_cases(cases: Cases) -> None:
    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        full_inputs = {"server": "edge", "credentials": "none", **inputs}
        cases.add(case_id, description, "decode_request", full_inputs, lambda: decode_request(full_inputs), error, because)

    head, statement = b64u(b"head bytes"), b64u(b"signed cancel statement")
    cancel = f"/v1/cancel/{ACCOUNT}"
    add("edge-cancel-head", "A head alone, the next the objects lack (rule 91)", method="POST", target=cancel, body=json_text({"head": head}))
    add("edge-cancel-statement", "A cancel statement alone (rule 91)", method="POST", target=cancel, body=json_text({"cancel": statement}))
    add("edge-cancel-both", "A head and the statement after it (rule 91)", method="POST", target=cancel,
        body=json_text({"head": head, "cancel": statement}))
    add("edge-cancel-neither", "Neither a head nor a statement (rule 91)", "invalid_request", "not one or both", method="POST", target=cancel,
        body=json_text({}))
    add("edge-cancel-extra-member", "A member rule 91 doesn't list (rule 91)", "invalid_request", "not one or both", method="POST", target=cancel,
        body=json_text({"cancel": statement, "account": ACCOUNT}))
    add("edge-cancel-two-heads", "Two heads in one request (rule 91)", "invalid_request", "head breaks", method="POST", target=cancel,
        body=json_text({"head": [head, head]}))
    for credentials in ("bearer", "signature", "both"):
        add(f"edge-cancel-credentials-{credentials}", f"A request carrying credentials ({credentials}), which the edge's routes refuse (rule 90)",
            "invalid_request", "a credential", credentials=credentials, method="POST", target=cancel, body=json_text({"cancel": statement}))
    add("edge-account-short", "An account id of 31 bytes (rule 92.2)", "invalid_request", "path account", method="POST",
        target=f"/v1/cancel/{b64u(bytes(31))}", body=json_text({"cancel": statement}))
    add("edge-account-user-id", "A user id in place of an account id (rule 92.2)", "invalid_request", "path account", method="GET",
        target="/v1/heads/u-ana")
    for name, template, size in (("head", {"head": "$zeros"}, 2097152), ("cancel", {"cancel": "$zeros"}, 2048)):
        add(f"edge-member-{name}-at-limit", f"A {name} of {size} bytes is accepted (rule 91)", method="POST", target=cancel,
            body=json_text(template), zeros=size)
        add(f"edge-member-{name}-over-limit", f"A {name} of {size + 1} bytes (rule 91)", "invalid_request", f"{name} breaks", method="POST",
            target=cancel, body=json_text(template), zeros=size + 1)
    text = json_text({"cancel": statement})
    add("edge-cancel-body-at-limit", "An edge_cancel body of exactly 3145728 bytes is accepted (rule 10.3)", method="POST", target=cancel, body=text,
        pad=3145728 - len(text))
    add("edge-cancel-body-over-limit", "An edge_cancel body of 3145729 bytes (rule 10.3)", "too_large", method="POST", target=cancel, body=text,
        pad=3145729 - len(text))
    add("edge-cancel-malformed", "A body that isn't JSON (rule 92.2)", "malformed", method="POST", target=cancel, body="not json")
    add("edge-heads", "The per-person object's heads from a seq on, as a recovering device reads them (rule 94)", method="GET",
        target=f"/v1/heads/{ACCOUNT}?from=3&limit=100")
    add("edge-heads-no-query", "The heads from the genesis on, by default (rule 94)", method="GET", target=f"/v1/heads/{ACCOUNT}")
    add("edge-heads-limit-over", "A limit of 101 (rule 94)", "invalid_request", "query", method="GET", target=f"/v1/heads/{ACCOUNT}?limit=101")
    add("edge-heads-after", "A query member edge_heads doesn't list (rule 94)", "invalid_request", "query", method="GET",
        target=f"/v1/heads/{ACCOUNT}?after=3")
    add("edge-heads-body", "A GET with a body: its limit is 0 (rule 10.3)", "too_large", method="GET", target=f"/v1/heads/{ACCOUNT}", body="{}")
    add("edge-order-size-before-credentials", "An oversized body with a session token: the size is checked first", "too_large",
        credentials="bearer", method="POST", target=cancel, body=text, pad=3145729 - len(text))
    add("edge-order-credentials-before-path", "A session token and a bad account: the credential is checked first", "invalid_request",
        "a credential", credentials="bearer", method="GET", target="/v1/heads/u-ana")
    add("edge-route-at-backend", "edge_cancel sent to the backend, which has no such route (rule 90)", "not_found", server="backend", method="POST",
        target=cancel, body=json_text({"cancel": statement}))
    add("edge-heads-at-backend", "edge_heads sent to the backend (rule 90)", "not_found", server="backend", method="GET",
        target=f"/v1/heads/{ACCOUNT}")
    add("edge-backend-route-at-edge", "A backend route sent to the edge (rule 90)", "not_found", method="GET", target="/v1/bundle")
    add("edge-order-target-before-route", "A bad target whose path no route has: the target is checked first (rules 2 and 92.1)", "invalid_request",
        "not a target", method="GET", target="/v1/nothing%20")
    add("edge-target-percent", "A target with percent-encoding (rules 2 and 92.1)", "invalid_request", "not a target", method="POST",
        target=cancel + "%20", body=json_text({"cancel": statement}))
    add("edge-order-path-before-body", "A bad account and a malformed body: the account is checked first (rule 92.2)", "invalid_request",
        "path account", method="POST", target=f"/v1/cancel/{b64u(bytes(31))}", body="not json")
    add("edge-order-credentials-before-body", "A session token and a malformed body: the credential is checked first (rule 92.1)", "invalid_request",
        "a credential", credentials="bearer", method="POST", target=cancel, body="not json")


def activation_cases(cases: Cases) -> None:
    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "check_activation", inputs, lambda: check_activation(inputs), error, because)

    nonce = label("activation nonce", 16)
    base = {"time": str(NOW), "nonce": b64u(nonce), "at": NOW, "request_nonce": nonce}
    add("activation-session", "Under a session intent, with no receipt, the request's own time and nonce (rule 83)", kind="session", receipt=False,
        **base)
    add("activation-sub", "Under a sub-intent, with no receipt (rule 83)", kind="sub", receipt=False, **base)
    for kind in ("routine", "task", "renewal"):
        add(f"activation-{kind}-receipt", f"Under a {kind} intent, with the receipt that binds the activation (rule 83)", kind=kind, receipt=True,
            **base)
    add("activation-routine-no-receipt", "Under a routine intent with no receipt: verify_activation_request refuses it, not this check (rule 83.2)",
        kind="routine", receipt=False, **base)
    add("activation-time-zero", "Sylo-Time 0, written 0, matches at 0", kind="session", receipt=False,
        **{**base, "time": "0", "at": 0})
    add("activation-receipt-under-session", "A receipt under a session intent (rule 83.1)", "invalid_request", "a receipt", kind="session",
        receipt=True, **base)
    add("activation-receipt-under-sub", "A receipt under a sub-intent (rule 83.1)", "invalid_request", "a receipt", kind="sub", receipt=True, **base)
    add("activation-at-later", "An activation request made 1 ms after the request's time (rule 83.3)", "activation_refused", "time",
        kind="session", receipt=False, **{**base, "at": NOW + 1})
    add("activation-at-earlier", "An activation request made 1 ms before the request's time (rule 83.3)", "activation_refused", "time",
        kind="routine", receipt=True, **{**base, "at": NOW - 1})
    add("activation-nonce-other", "An activation request with another nonce than the request's (rule 83.3)", "activation_refused", "nonce",
        kind="session", receipt=False, **{**base, "request_nonce": label("other nonce", 16)})
    add("activation-order-receipt-before-time", "A receipt under a session intent and another time: the receipt is checked first", "invalid_request",
        "a receipt", kind="session", receipt=True, **{**base, "at": NOW + 1})
    add("activation-order-time-before-nonce", "Another time and another nonce: the time is checked first", "activation_refused", "time",
        kind="session", receipt=False, **{**base, "at": NOW + 1, "request_nonce": label("other nonce", 16)})


def changeset_cases(cases: Cases) -> None:
    kid4, kid3, kid2, kid_vault = label("kid core 4"), label("kid core 3"), label("kid core 2"), label("kid vault 1")
    writable = {
        "core": [{"kid": kid4, "epoch": 4, "kem": KEM_X25519}, {"kid": kid3, "epoch": 3, "kem": KEM_X25519}],
        "conversation": [{"kid": label("kid conversation 1"), "epoch": 1, "kem": KEM_X25519}],
        "vault": [{"kid": kid_vault, "epoch": 1, "kem": KEM_X25519}],
    }
    granted = [{"scope": "core", "epoch": 3}, {"scope": "core", "epoch": 4}]

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        full = {"caller": SERVICE, "replay": "none", "granted": granted, "writable": writable, "quota_left": 1000, "records_left": 1000, "log_available": True}
        full |= inputs
        # The records' sub-cap has as much left as the quota, unless a case says otherwise (rule 39.6).
        full["records_left"] = inputs.get("records_left", full["quota_left"])
        cases.add(case_id, description, "check_changeset", full, lambda: check_changeset(full), error, because)

    def ctx(record: str, version: int, scope: str = "core", kind: str = "memory") -> dict[str, Value]:
        return {"use": "record", "scope": scope, "kind": kind, "id": record, "version": version}

    def header(kid: bytes, context: dict[str, Value], tag: str = "new") -> dict[str, Value]:
        return {"v": 1, "type": "envelope", "kem": KEM_X25519, "kid": kid, "enc": label(f"{tag} enc"), "wrap": label(f"{tag} wrap", 80),
                "ctx": context, "auth": True}

    def put(record: str, version: int, kid: bytes = kid4, scope: str = "core", size: int = 300, kind: str = "memory", **changes: Value) -> dict[str, Value]:
        sealed = {**header(kid, ctx(record, version, scope, kind)), **changes}
        return {"op": "put", "scope": scope, "kind": kind, "id": record, "version": version, "header": sealed, "size": size}

    def delete(record: str, version: int, scope: str = "core") -> dict[str, Value]:
        return {"op": "delete", "scope": scope, "kind": "memory", "id": record, "version": version}

    def rewrap(record: str, version: int, kid: bytes = kid4, size: int = 200, **changes: Value) -> dict[str, Value]:
        sealed = {**header(kid, ctx(record, version)), **changes}
        return {"op": "rewrap", "scope": "core", "kind": "memory", "id": record, "version": version, "header": sealed, "size": size}

    none = {"version": 0, "header": None, "epoch": None, "size": 0}

    def stored(record: str, version: int, kid: bytes = kid3, epoch: int | None = 3, size: int = 200) -> dict[str, Value]:
        return {"version": version, "header": header(kid, ctx(record, version), "old"), "epoch": epoch, "size": size}

    def deleted(version: int) -> dict[str, Value]:
        return {"version": version, "header": None, "epoch": None, "size": DELETION_BYTES}

    app = {"caller": APP, "granted": []}
    add("changeset-new-record", "A new record at version 1: applied, nothing logged (rule 63)", changes=[put("m1", 1)], stored=[none])
    add("changeset-app-new-record", "An app's new record", changes=[put("m1", 1)], stored=[none], **app)
    add("changeset-overwrite-logged", "An overwrite from your Sylo is logged (rule 63)", changes=[put("m1", 4)], stored=[stored("m1", 3)])
    add("changeset-delete-logged", "A delete of an envelope from your Sylo is logged (rule 63)", changes=[delete("m1", 4)], stored=[stored("m1", 3)])
    add("changeset-delete-after-deletion", "A delete after a deletion: the newest version isn't an envelope (rules 38 and 39.4)", "version_conflict",
        changes=[delete("m1", 5)], stored=[deleted(4)])
    add("changeset-delete-never-written", "A delete of a record never written (rules 38 and 39.4)", "version_conflict", changes=[delete("m1", 1)],
        stored=[none])
    add("changeset-delete-at-full-quota", "A delete with the quota full: its net change isn't positive, so it applies (rule 39.6)",
        changes=[delete("m1", 4)], stored=[stored("m1", 3, size=300)], quota_left=0)
    add("changeset-delete-small-envelope", "A delete of an envelope smaller than a deletion row, the quota full: its row counts no more, so it applies",
        changes=[delete("m1", 4)], stored=[stored("m1", 3, size=239)], quota_left=0)
    add("changeset-grows-by-one-at-full-quota", "A net change of 1 byte with nothing left in the quota (rule 39.6)", "quota_exceeded", "quota",
        changes=[put("m1", 4, size=201)], stored=[stored("m1", 3)], quota_left=0)
    add("changeset-past-quota-net-zero", "Past the quota, a changeset that doesn't grow usage still applies (rule 39.6)", changes=[put("m1", 4, size=200)],
        stored=[stored("m1", 3)], quota_left=-100)
    add("changeset-put-after-deletion-quota", "A put after a deletion counts its envelope less the deletion row's 256 bytes (rule 39.6)",
        changes=[put("m1", 5, size=356)], stored=[deleted(4)], quota_left=100)
    add("changeset-put-after-deletion", "A put after a deletion writes the next version, and loses nothing (rule 38)", changes=[put("m1", 5)],
        stored=[deleted(4)])
    add("changeset-rewrap-logged", "A re-wrap from your Sylo keeps the version and is logged (rules 36 and 63)", changes=[rewrap("m1", 3)],
        stored=[stored("m1", 3)])
    add("changeset-app-destructive-unlogged", "An app's overwrite needs no entry, so it applies with no epoch to log to", changes=[put("m1", 4)],
        stored=[stored("m1", 3)], log_available=False, **app)
    add("changeset-replay-same", "The id applied before with the same body: its first answer, nothing changed (rule 39.1)", changes=[put("m1", 1)],
        stored=[none], replay="same")
    add("changeset-order-replay-first", "A replay whose changes would now fail every check still gets its first answer (rule 39.1)",
        changes=[put("m1", 9, kid=kid2, size=5200)], stored=[stored("m1", 3)], replay="same")
    add("changeset-replay-other", "The id applied before with another body (rule 39.1)", "id_reused", changes=[put("m1", 1)], stored=[none],
        replay="other")
    add("changeset-order-replay-before-envelope", "Another body under a used id, with a bad envelope: the id is checked first (rule 39.1)",
        "id_reused", changes=[put("m1", 1, ctx=ctx("m1", 2))], stored=[none], replay="other")
    add("changeset-wrong-context", "A put whose envelope names another version (rule 39.2)", "wrong_context", changes=[put("m1", 1, ctx=ctx("m1", 2))],
        stored=[none])
    add("changeset-wrong-epoch", "A put sealed to an epoch that isn't writable (rule 39.2)", "wrong_epoch", changes=[put("m1", 1, kid=kid2)],
        stored=[none])
    add("changeset-not-authenticated", "A put whose envelope isn't authenticated (rule 39.2)", "not_authenticated",
        changes=[{**put("m1", 1), "header": {k: v for k, v in put("m1", 1)["header"].items() if k != "auth"}}], stored=[none])
    add("changeset-second-change-bad", "One bad change refuses the whole changeset (rule 39.2)", "wrong_epoch",
        changes=[put("m1", 1), put("m2", 1, kid=kid2)], stored=[none, none])
    add("changeset-vault-service", "A put in vault from your Sylo (rule 39.3)", "not_in_intent", "vault",
        changes=[put("v1", 1, kid=kid_vault, scope="vault")], stored=[none])
    add("changeset-vault-app", "An app may write vault", changes=[put("v1", 1, kid=kid_vault, scope="vault")], stored=[none], **app)
    add("changeset-scope-not-named", "A delete in a scope the intent names in no epoch (rule 39.3)", "not_in_intent", "scope",
        changes=[delete("c1", 2, scope="conversation")], stored=[stored("c1", 1)])
    add("changeset-order-envelope-before-scope", "A bad envelope in a scope not named: the envelope is checked first (rule 39.2)", "wrong_context",
        changes=[put("c1", 1, scope="conversation", kid=label("kid conversation 1"), ctx=ctx("c1", 2, "conversation"))], stored=[none])
    add("changeset-version-skip", "A put that skips a version (rule 39.4)", "version_conflict", changes=[put("m1", 3)], stored=[stored("m1", 1)])
    add("changeset-version-first-at-two", "A first put at version 2 (rule 39.4)", "version_conflict", changes=[put("m1", 2)], stored=[none])
    add("changeset-rewrap-of-deletion", "A re-wrap of a record whose newest version is a deletion (rules 38 and 39.4)", "version_conflict",
        changes=[rewrap("m1", 4)], stored=[deleted(4)])
    add("changeset-rewrap-next-version", "A re-wrap at the next version, not the stored one (rules 38 and 39.4)", "version_conflict",
        changes=[rewrap("m1", 4)], stored=[stored("m1", 3)])
    add("changeset-order-scope-before-version", "A scope not named and a version that doesn't follow: the scope is checked first (rule 39.3)",
        "not_in_intent", changes=[delete("c1", 9, scope="conversation")], stored=[stored("c1", 1)])
    add("changeset-rewrap-mismatch", "A re-wrap that changes the context (rule 39.5)", "rewrap_mismatch", changes=[rewrap("m1", 3, ctx=ctx("m2", 3))],
        stored=[stored("m1", 3)])
    add("changeset-rewrap-backwards", "A re-wrap back to an older epoch (rule 39.5)", "wrong_epoch", changes=[rewrap("m1", 3, kid=kid3)],
        stored=[stored("m1", 3, kid=kid4, epoch=4)])
    add("changeset-order-version-before-rewrap", "A version that doesn't follow and a re-wrap mismatch: the version is checked first (rule 39.4)",
        "version_conflict", changes=[rewrap("m1", 4, ctx=ctx("m2", 4))], stored=[stored("m1", 3)])
    add("changeset-rewrap-epochs-not-named", "Your Sylo re-wrapping from an epoch its intent doesn't name (rule 39.5)", "not_in_intent", "epochs",
        changes=[rewrap("m1", 3)], stored=[stored("m1", 3, kid=kid2, epoch=2)])
    add("changeset-app-rewrap-old-epoch", "A device re-wraps from any older epoch", changes=[rewrap("m1", 3)], stored=[stored("m1", 3, kid=kid2, epoch=2)],
        **app)
    add("changeset-order-rewrap-before-epochs", "A re-wrap mismatch from an epoch not named: rule 36 is checked first (rule 39.5)",
        "rewrap_mismatch", changes=[rewrap("m1", 3, ctx=ctx("m2", 3))], stored=[stored("m1", 3, kid=kid2, epoch=2)])
    add("changeset-rewrap-growth-quota", "A re-wrap to a larger header grows the record past the quota (rule 39.6)", "quota_exceeded", "quota",
        changes=[rewrap("m1", 3, size=1201)], stored=[stored("m1", 3)])
    add("changeset-rewrap-growth-exact", "A re-wrap whose larger header reaches the quota exactly", changes=[rewrap("m1", 3, size=1200)],
        stored=[stored("m1", 3)])
    add("changeset-quota", "A changeset past the person's quota (rule 39.6)", "quota_exceeded", changes=[put("m1", 1, size=1001)], stored=[none])
    add("changeset-quota-exact", "A changeset that reaches the quota exactly", changes=[put("m1", 1, size=1000)], stored=[none])
    # Rule 39.6: a full Drive stops what fills it and never the living records (the conversation, memory, the journal).
    with_files = {"granted": [*granted, {"scope": "files", "epoch": 1}],
                  "writable": {**writable, "files": [{"kid": kid4, "epoch": 1, "kem": KEM_X25519}]}}
    add("changeset-living-past-quota", "A living record is never stopped by the one quota being used up; the records' sub-cap has room (rule 39.6)",
        changes=[put("m1", 1, size=300)], stored=[none], quota_left=0, records_left=1000)
    add("changeset-living-past-records-cap", "A living record is stopped by the records' sub-cap (rule 39.6)", "quota_exceeded", "records",
        changes=[put("m1", 1, size=300)], stored=[none], quota_left=1000000, records_left=100)
    add("changeset-files-record-past-quota", "A record of scope files is held to the one quota (rule 39.6)", "quota_exceeded", "quota",
        changes=[put("f1", 1, scope="files", kind="file", size=300)], stored=[none], quota_left=0, records_left=1000000, **with_files)
    add("changeset-app-kv-past-quota", "An app's saved items (core, app-kv) are held to the one quota (rule 39.6)", "quota_exceeded", "quota",
        changes=[put("k1", 1, kind="app-kv", size=300)], stored=[none], quota_left=0, records_left=1000000)
    add("changeset-artifact-past-quota", "A document's catalog record (core, artifact) fills the Drive and is held to the one quota (rule 39.6, from 1.47)",
        "quota_exceeded", "quota", changes=[put("x1", 1, kind="artifact", size=300)], stored=[none], quota_left=0, records_left=1000000)
    add("changeset-files-record-with-room", "A record of scope files with room in the quota and in the records' sub-cap is taken (rule 39.6)",
        changes=[put("f1", 1, scope="files", kind="file", size=300)], stored=[none], quota_left=1000, records_left=1000, **with_files)
    add("changeset-files-record-past-records-cap", "A filling record is also held to the records' sub-cap (rule 39.6)", "quota_exceeded", "records",
        changes=[put("f1", 1, scope="files", kind="file", size=300)], stored=[none], quota_left=1000000, records_left=100, **with_files)
    add("changeset-mixed-filling-refused", "A living and a filling record together: refused when the filling one passes the quota, whatever the living one does (rule 39.6)",
        "quota_exceeded", "quota", changes=[put("m1", 1, size=150), put("f1", 1, scope="files", kind="file", size=300)], stored=[none, none],
        quota_left=200, records_left=1000, **with_files)
    add("changeset-order-epochs-before-quota", "A re-wrap's epochs not named and past the quota: the epochs are checked first (rule 39.5)",
        "not_in_intent", changes=[rewrap("m1", 3, size=5200)], stored=[stored("m1", 3, kid=kid2, epoch=2)])
    add("changeset-log-unavailable", "Your Sylo's overwrite with no current core epoch to log it to (rule 39.7)", "log_unavailable",
        changes=[put("m1", 4)], stored=[stored("m1", 3)], log_available=False)
    add("changeset-new-record-no-log", "A new record needs no entry, so it applies with no epoch to log to", changes=[put("m1", 1)], stored=[none],
        log_available=False)
    add("changeset-order-quota-before-log", "Past the quota with no epoch to log to: the quota is checked first (rule 39.6)", "quota_exceeded",
        changes=[put("m1", 4, size=5200)], stored=[stored("m1", 3)], log_available=False)


def read_cases(cases: Cases) -> None:
    def add(case_id: str, description: str, error: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "authorize_read", inputs, lambda: authorize_read(inputs), error)

    granted = [{"scope": "conversation", "epoch": 7}, {"scope": "core", "epoch": 3}, {"scope": "core", "epoch": 4}]
    add("read-all-granted", "Every envelope in a granted epoch is served and counted", granted=granted, reads=10, used=2, scope="core",
        epochs=[3, 4, 4])
    add("read-withheld-epoch", "An envelope in an epoch the intent doesn't name is withheld, and not counted (rule 57.2)", granted=granted,
        reads=10, used=0, scope="core", epochs=[4, 2, 3])
    add("read-withheld-no-epoch", "An envelope whose epoch the newest head no longer lists is withheld (rule 57.2)", granted=granted, reads=10,
        used=0, scope="core", epochs=[None, 4])
    add("read-epoch-of-other-scope", "An epoch number granted only for another scope doesn't count for this one", granted=granted, reads=10,
        used=0, scope="core", epochs=[7])
    add("read-nothing-selected", "No envelopes selected: nothing served or counted", granted=granted, reads=1, used=1, scope="core", epochs=[])
    add("read-budget-exact", "Serving exactly the reads left is allowed (rule 58)", granted=granted, reads=5, used=3, scope="core", epochs=[3, 4])
    add("read-budget-stops-page", "The page stops before the first envelope past the reads left (rule 58)", granted=granted, reads=5, used=3,
        scope="core", epochs=[3, 4, 4, 3])
    add("read-budget-withheld-before-stop", "Withheld records before the stop stay in the page, and the stop comes at the budget (rule 58)",
        granted=granted, reads=5, used=4, scope="core", epochs=[3, 1, None, 4, 2])
    add("read-budget-first-exhausted", "No reads left for the first envelope to serve (rule 58)", "read_budget_exhausted", granted=granted, reads=5,
        used=5, scope="core", epochs=[3, 4])
    add("read-budget-withheld-then-exhausted", "Withheld records, then one to serve with no reads left: the page holds the withheld ones",
        granted=granted, reads=5, used=5, scope="core", epochs=[1, 3])
    add("read-budget-spent-all-withheld", "With no reads left, a page that serves nothing is still answered", granted=granted, reads=5, used=5,
        scope="core", epochs=[1, None])
    add("read-scope-not-named", "A scope the intent names in no epoch (rule 57.1)", "not_in_intent", granted=granted, reads=10, used=0,
        scope="files", epochs=[1])
    add("read-routine-other-id", "Another routine's scope is another scope (rule 57.1)", "not_in_intent",
        granted=[{"scope": ROUTINE, "epoch": 1}], reads=10, used=0, scope=OTHER_ROUTINE, epochs=[1])
    add("read-vault", "No intent names vault, so a vault read is refused (rules 57.1 and 62)", "not_in_intent", granted=granted, reads=10,
        used=0, scope="vault", epochs=[1])
    add("read-order-scope-before-budget", "A scope not named, with no reads left: the scope is checked first", "not_in_intent", granted=granted,
        reads=1, used=1, scope="files", epochs=[1])
    add("read-budget-overspent", "used past reads, which rules 28 and 58 never allow: a reader that meets it serves nothing more",
        "read_budget_exhausted", granted=granted, reads=10, used=11, epochs=[3, 3, 3], scope="core")
    add("read-budget-overspent-withheld", "used past reads, and only withheld records selected: answered, nothing counted (rule 58)", granted=granted,
        reads=10, used=11, scope="core", epochs=[1, None])
    add("read-blob-overspent", "A blob with used past reads (rules 28 and 60)", "read_budget_exhausted", granted=granted, reads=10, used=11,
        scope="core", epochs=[4], blob=True)
    add("read-blob-scope-not-named", "A blob in a scope the intent names in no epoch (rule 60)", "not_in_intent", granted=granted, reads=10, used=0,
        scope="files", epochs=[1], blob=True)
    add("read-blob-order-scope-before-epoch", "A blob in a scope not named, at an epoch not granted: the scope is checked first (rule 60)",
        "not_in_intent", granted=granted, reads=10, used=0, scope="files", epochs=[9], blob=True)
    add("read-blob", "A blob in a granted epoch is served (rule 60)", granted=granted, reads=10, used=0, scope="core", epochs=[4], blob=True)
    add("read-blob-epoch-not-granted", "A blob in an epoch the intent doesn't name (rule 60)", "epoch_not_granted", granted=granted, reads=10,
        used=0, scope="core", epochs=[2], blob=True)
    add("read-blob-no-epoch", "A blob whose epoch the newest head no longer lists (rule 60)", "epoch_not_granted", granted=granted, reads=10,
        used=0, scope="core", epochs=[None], blob=True)
    add("read-blob-exhausted", "A blob with no reads left (rule 60)", "read_budget_exhausted", granted=granted, reads=10, used=10, scope="core",
        epochs=[4], blob=True)
    add("read-blob-order-epoch-before-budget", "A blob in an epoch not named, with no reads left: the epoch is checked first", "epoch_not_granted",
        granted=granted, reads=10, used=10, scope="core", epochs=[2], blob=True)


def write_cases(cases: Cases) -> None:
    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "authorize_write", inputs, lambda: authorize_write(inputs), error, because)

    granted = [{"scope": "conversation", "epoch": 7}, {"scope": "core", "epoch": 3}, {"scope": "core", "epoch": 4}]

    def put(scope: str, epoch: int | None = 4) -> dict[str, Value]:
        return {"op": "put", "scope": scope, "epoch": epoch, "from": None}

    def delete(scope: str) -> dict[str, Value]:
        return {"op": "delete", "scope": scope, "epoch": None, "from": None}

    def rewrap(scope: str, old: int, new: int) -> dict[str, Value]:
        return {"op": "rewrap", "scope": scope, "epoch": new, "from": old}

    add("write-put-delete-named", "Puts and deletes in scopes the intent names are allowed", granted=granted,
        changes=[put("core"), delete("conversation"), put("core", 9)])
    add("write-rewrap-both-named", "A re-wrap between two epochs the intent names is allowed (rule 62)", granted=granted, changes=[rewrap("core", 3, 4)])
    add("write-scope-not-named", "A put in a scope the intent doesn't name (rule 62)", "not_in_intent", "scope not named", granted=granted,
        changes=[put("files")])
    add("write-delete-not-named", "A delete in a scope the intent doesn't name (rule 62)", "not_in_intent", "scope not named", granted=granted,
        changes=[delete("connectors")])
    add("write-vault", "A put in vault, never allowed (rule 62)", "not_in_intent", "vault", granted=granted, changes=[put("vault")])
    add("write-vault-delete", "A delete in vault, even with an intent naming it (rule 62)", "not_in_intent", "vault",
        granted=[{"scope": "vault", "epoch": 1}], changes=[delete("vault")])
    add("write-rewrap-from-not-named", "A re-wrap from an epoch the intent doesn't name (rule 62)", "not_in_intent", "epochs not both named",
        granted=granted, changes=[rewrap("core", 2, 4)])
    add("write-rewrap-to-not-named", "A re-wrap to an epoch the intent doesn't name (rule 62)", "not_in_intent", "epochs not both named",
        granted=granted, changes=[rewrap("core", 3, 5)])
    add("write-one-bad-change", "One change out of the intent refuses the whole set", "not_in_intent", "scope not named", granted=granted,
        changes=[put("core"), put("profile"), delete("conversation")])


def epoch_cases(cases: Cases) -> None:
    def entry(scope: str, epoch: int, start: int, kem: int = KEM_X25519) -> dict[str, Value]:
        return {"scope": scope, "epoch": epoch, "kem": kem, "pk": label(f"{scope} {epoch}"), "from": start}

    day = 86400000
    entries = [
        entry("conversation", 1, NOW - 9 * day),
        entry("core", 1, NOW - 20 * day),
        entry("core", 2, NOW - 13 * day),
        entry("core", 3, NOW - 6 * day),
        entry("core", 4, NOW + SKEW),
        entry("core", 5, NOW + SKEW + 1),
    ]

    def writable(case_id: str, description: str, **inputs: Value) -> None:
        cases.add(case_id, description, "writable_epochs", inputs, lambda: writable_epochs(inputs), None)

    writable("writable-two-newest", "The current epoch, and one starting within 2 minutes, newest first (rule 33)", entries=entries, scope="core",
             now=NOW)
    writable("writable-later", "A day later, only the current epoch is writable", entries=entries, scope="core", now=NOW + day)
    turn = [entry("core", 3, NOW - 10 * day), entry("core", 4, NOW)]
    writable("writable-after-turn", "A minute after a turn, the epoch before it is still writable", entries=turn, scope="core", now=NOW + 60000)
    writable("writable-after-turn-last", "119,999 ms after a turn, the epoch before it is still writable", entries=turn, scope="core",
             now=NOW + SKEW - 1)
    writable("writable-after-turn-edge", "Exactly 2 minutes after a turn, the epoch before it is no longer writable", entries=turn, scope="core",
             now=NOW + SKEW)
    writable("writable-after-turn-past", "Past 2 minutes after a turn, only the current epoch", entries=turn, scope="core", now=NOW + SKEW + 1)
    close = [entry("core", 3, NOW - 10 * day), entry("core", 4, NOW + 60000), entry("core", 5, NOW + 90000)]
    writable("writable-two-starting", "Two epochs starting within 2 minutes don't push out the current one", entries=close, scope="core", now=NOW)
    writable("writable-one-epoch", "A scope with one epoch has one writable epoch", entries=entries, scope="conversation", now=NOW)
    writable("writable-none", "A scope with no epoch has none", entries=entries, scope="files", now=NOW)
    writable("writable-before-any", "Before a scope's first epoch starts, nothing is writable", entries=entries, scope="conversation",
             now=NOW - 10 * day)

    def current(case_id: str, description: str, error: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "log_epoch", inputs, lambda: log_epoch(inputs), error)

    current("log-epoch-current", "The current core epoch: the latest from not after now, with no skew", entries=entries, now=NOW)
    current("log-epoch-at-from", "An epoch is current from its from on", entries=entries, now=NOW + SKEW)
    current("log-epoch-none", "No core epoch has started (rule 59)", "log_unavailable", entries=entries, now=NOW - 21 * day)
    current("log-epoch-no-core", "No core epoch at all (rule 59)", "log_unavailable", entries=[entry("conversation", 1, NOW - day)], now=NOW)
    current("log-epoch-kem-not-implemented", "The current core epoch's KEM isn't one the backend seals with (rule 59)", "log_unavailable",
            entries=[entry("core", 1, NOW - 2 * day), entry("core", 2, NOW - day, KEM_XWING)], now=NOW)


def envelope_cases(cases: Cases) -> None:
    account = label("account")
    record_ctx = {"use": "record", "scope": "core", "kind": "memory", "id": "m1", "version": 3}
    kid_new, kid_old, kid_other = label("kid core 4"), label("kid core 3"), label("kid files 1")
    writable = [{"kid": kid_new, "epoch": 4, "kem": KEM_X25519}, {"kid": kid_old, "epoch": 3, "kem": KEM_X25519}]
    header = {"v": 1, "type": "envelope", "kem": 32, "kid": kid_new, "enc": label("enc"), "wrap": label("wrap", 80), "ctx": record_ctx, "auth": True}

    def check(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "check_envelope", inputs, lambda: check_envelope(inputs), error, because)

    check("envelope-accepted", "An authenticated envelope with the record's context, sealed to a writable epoch", header=header, context=record_ctx,
          writable=writable)
    check("envelope-older-writable", "Sealed to the older of the two writable epochs", header={**header, "kid": kid_old}, context=record_ctx,
          writable=writable)
    check("envelope-log", "An Unlock Log entry's context", header={**header, "ctx": {"use": "unlock-log", "account": account}},
          context={"use": "unlock-log", "account": account}, writable=writable)
    check("envelope-log-unauthenticated", "An unauthenticated Unlock Log entry: rule 68.2 doesn't ask for authentication",
          header={k: v for k, v in {**header, "ctx": {"use": "unlock-log", "account": account}}.items() if k != "auth"},
          context={"use": "unlock-log", "account": account}, writable=writable)
    blob_ctx = {"use": "blob", "scope": "core", "id": "b1"}
    check("envelope-blob", "A blob's envelope, with its scope in the context (rule 47)", header={**header, "ctx": blob_ctx}, context=blob_ctx,
          writable=writable)
    check("envelope-blob-other-scope", "A blob context naming another scope than the epoch's: the backend checks against that scope's epochs (rule 49)",
          "wrong_epoch", header={**header, "ctx": {**blob_ctx, "scope": "files"}}, context={**blob_ctx, "scope": "files"},
          writable=[{"kid": kid_other, "epoch": 1, "kem": KEM_X25519}])
    check("envelope-wrong-version", "A context naming another version (rule 35.2)", "wrong_context", header=header,
          context={**record_ctx, "version": 4}, writable=writable)
    check("envelope-context-member-missing", "A context missing a member (rule 35.2)", "wrong_context",
          header={**header, "ctx": {k: v for k, v in record_ctx.items() if k != "scope"}}, context=record_ctx, writable=writable)
    check("envelope-context-type", "A context whose version is text, not an integer (rule 35.2)", "wrong_context",
          header={**header, "ctx": {**record_ctx, "version": "3"}}, context=record_ctx, writable=writable)
    check("envelope-not-writable", "Sealed to an epoch that isn't writable (rule 35.3)", "wrong_epoch", header={**header, "kid": label("kid core 2")},
          context=record_ctx, writable=writable)
    check("envelope-other-scope", "Sealed to another scope's epoch (rule 35.3)", "wrong_epoch", header={**header, "kid": kid_other},
          context=record_ctx, writable=writable)
    check("envelope-kem-mismatch", "A KEM that isn't the writable epoch's: the envelope couldn't be opened (rule 35.3)", "wrong_epoch", "KEM",
          header={**header, "kem": KEM_XWING}, context=record_ctx, writable=writable)
    check("envelope-unauthenticated", "No auth (rule 35.4)", "not_authenticated", header={k: v for k, v in header.items() if k != "auth"},
          context=record_ctx, writable=writable)
    check("envelope-order-context-before-epoch", "A wrong context and an unwritable epoch: the context is checked first", "wrong_context",
          header={**header, "kid": kid_other}, context={**record_ctx, "id": "m2"}, writable=writable)
    check("envelope-order-epoch-before-auth", "An unwritable epoch and no auth: the epoch is checked first", "wrong_epoch",
          header={k: v for k, v in {**header, "kid": kid_other}.items() if k != "auth"}, context=record_ctx, writable=writable)

    stored = {**header, "kid": kid_old, "enc": label("old enc"), "wrap": label("old wrap", 80)}
    xwing = [{"kid": kid_new, "epoch": 4, "kem": KEM_XWING}, {"kid": kid_old, "epoch": 3, "kem": KEM_X25519}]

    def rewrap(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "check_rewrap", inputs, lambda: check_rewrap(inputs), error, because)

    rewrap("rewrap-accepted", "Only kid, enc and wrap changed, forward to a writable epoch of the same scope", stored=stored, stored_epoch=3,
           header=header, writable=writable)
    rewrap("rewrap-kem-changed", "The KEM changes too, when the newer epoch's entry names it", stored=stored, stored_epoch=3,
           header={**header, "kem": KEM_XWING}, writable=xwing)
    rewrap("rewrap-from-dropped-epoch", "A stored envelope whose epoch the newest head no longer lists may move to any writable epoch", stored=stored,
           stored_epoch=None, header={**header, "kid": kid_old}, writable=writable)
    rewrap("rewrap-context-changed", "A re-wrap that changes the context (rule 36.2)", "rewrap_mismatch", stored=stored, stored_epoch=3,
           header={**header, "ctx": {**record_ctx, "version": 4}}, writable=writable)
    rewrap("rewrap-auth-removed", "A re-wrap that drops auth (rule 36.2)", "rewrap_mismatch", stored=stored, stored_epoch=3,
           header={k: v for k, v in header.items() if k != "auth"}, writable=writable)
    rewrap("rewrap-ext-added", "A re-wrap that adds ext (rule 36.2)", "rewrap_mismatch", stored=stored, stored_epoch=3,
           header={**header, "ext": {"note": 1}}, writable=writable)
    rewrap("rewrap-not-writable", "A re-wrap to an epoch that isn't writable (rule 36.3)", "wrong_epoch", stored=stored, stored_epoch=3,
           header={**header, "kid": kid_other}, writable=writable)
    rewrap("rewrap-backwards", "A re-wrap from epoch 4 back to epoch 3, which would undo a move forward (rule 36.3)", "wrong_epoch", "not forward",
           stored={**stored, "kid": kid_new}, stored_epoch=4, header={**header, "kid": kid_old}, writable=writable)
    rewrap("rewrap-same-epoch", "A re-wrap to the epoch it is already in, as a new wrap could destroy it (rule 36.3)", "wrong_epoch", "not forward",
           stored={**stored, "kid": kid_new}, stored_epoch=4, header={**header, "wrap": label("other wrap", 80)}, writable=writable)
    rewrap("rewrap-undo-xwing", "A re-wrap back from an X-Wing epoch to an older X25519 one (rule 36.3)", "wrong_epoch", "not forward",
           stored={**stored, "kid": kid_new, "kem": KEM_XWING}, stored_epoch=4, header={**header, "kid": kid_old}, writable=xwing)
    rewrap("rewrap-kem-mismatch", "A re-wrap whose KEM isn't the new epoch's (rule 36.3)", "wrong_epoch", "KEM", stored=stored, stored_epoch=3,
           header={**header, "kem": KEM_XWING}, writable=writable)
    blob_ctx = {"use": "blob", "scope": "core", "id": "b1"}
    rewrap("rewrap-blob", "A blob's header re-wrapped forward", stored={**stored, "ctx": blob_ctx}, stored_epoch=3, header={**header, "ctx": blob_ctx},
           writable=writable)
    rewrap("rewrap-ext-kept", "A header with ext, re-wrapped with the same ext", stored={**stored, "ext": {"note": 1}}, stored_epoch=3,
           header={**header, "ext": {"note": 1}}, writable=writable)
    unauthenticated = {k: v for k, v in header.items() if k != "auth"}
    rewrap("rewrap-unauthenticated-kept", "The check compares only; an unauthenticated header stays unauthenticated, which readers refuse",
           stored={k: v for k, v in stored.items() if k != "auth"}, stored_epoch=3, header=unauthenticated, writable=writable)
    rewrap("rewrap-auth-added", "A re-wrap that adds auth (rule 36.2)", "rewrap_mismatch", stored={k: v for k, v in stored.items() if k != "auth"},
           stored_epoch=3, header=header, writable=writable)
    rewrap("rewrap-order-mismatch-before-epoch", "A changed context to an unwritable epoch: the mismatch is checked first", "rewrap_mismatch",
           stored=stored, stored_epoch=3, header={**header, "kid": kid_other, "ctx": {**record_ctx, "id": "m2"}}, writable=writable)


def reader_cases(cases: Cases) -> None:
    def add(case_id: str, description: str, error: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "reader_epoch", inputs, lambda: reader_epoch(inputs), error)

    epochs = [
        {"scope": "core", "epoch": 3, "kid": label("kid core 3"), "kem": KEM_X25519},
        {"scope": "core", "epoch": 4, "kid": label("kid core 4"), "kem": KEM_X25519},
        {"scope": "profile", "epoch": 2, "kid": label("kid profile 2"), "kem": KEM_X25519},
        {"scope": ROUTINE, "epoch": 1, "kid": label("kid routine 1"), "kem": KEM_X25519},
    ]

    def header(name: str, kem: int = KEM_X25519) -> dict[str, Value]:
        return {"kid": label(name), "kem": kem}

    add("reader-record", "A core record sealed to a core epoch opens with that epoch's secret (rule 32)", header=header("kid core 3"), scope="core",
        epochs=epochs)
    add("reader-other-scope", "A core record sealed to a profile epoch is refused, whatever its context (rule 32)", "wrong_recipient",
        header=header("kid profile 2"), scope="core", epochs=epochs)
    add("reader-routine-scope", "A record of a routine's scope opens only with that routine's epoch", header=header("kid routine 1"), scope=ROUTINE,
        epochs=epochs)
    add("reader-routine-in-core", "A routine's epoch doesn't open a core record (rule 32)", "wrong_recipient", header=header("kid routine 1"),
        scope="core", epochs=epochs)
    dropped = [{"scope": "core", "epoch": 2, "kid": label("kid core 2"), "kem": KEM_X25519}]
    add("reader-dropped-epoch", "A record sealed to an epoch the last head dropped: refused in use, and shown to the person (rules 32 and 55)",
        "wrong_recipient", header=header("kid core 2"), scope="core", epochs=epochs, dropped=dropped, use="read")
    add("reader-dropped-restored", "The same record handed over from a restore opens with the dropped epoch's secret (rules 32 and 41)",
        header=header("kid core 2"), scope="core", epochs=epochs, dropped=dropped, use="restored")
    add("reader-dropped-log", "An Unlock Log entry sealed to a dropped core epoch opens, since entries are never re-wrapped (rule 67)",
        header=header("kid core 2"), scope="core", epochs=epochs, dropped=dropped, use="log")
    add("reader-unlisted", "A key id no head of the chain lists, even for a restore: refused (rule 32)", "wrong_recipient", header=header("kid core 1"),
        scope="core", epochs=epochs, dropped=dropped, use="restored")
    add("reader-log-entry", "An Unlock Log entry opens only with a core epoch (rule 67)", header=header("kid core 4"), scope="core", epochs=epochs)
    add("reader-log-entry-profile", "An Unlock Log entry sealed to a profile epoch is refused, so it is shown as suspect (rules 67 and 78)",
        "wrong_recipient", header=header("kid profile 2"), scope="core", epochs=epochs, use="log")
    other = [{"scope": "profile", "epoch": 1, "kid": label("kid profile 1"), "kem": KEM_X25519}]
    add("reader-log-other-scope-dropped", "An Unlock Log entry sealed to a dropped profile epoch: log entries look only among core epochs (rule 67)",
        "wrong_recipient", header=header("kid profile 1"), scope="core", epochs=epochs, dropped=[*dropped, *other], use="log")
    add("reader-restored-other-scope", "A restored core record sealed to a live profile epoch: refused (rules 32 and 41)", "wrong_recipient",
        header=header("kid profile 2"), scope="core", epochs=epochs, dropped=dropped, use="restored")
    add("reader-restored-other-scope-dropped", "A restored core record sealed to a dropped profile epoch: refused (rules 32 and 41)", "wrong_recipient",
        header=header("kid profile 1"), scope="core", epochs=epochs, dropped=[*dropped, *other], use="restored")
    add("reader-dropped-kem-mismatch", "A dropped epoch's key id under another KEM, even for a restore: refused (rule 32)", "wrong_recipient",
        header=header("kid core 2", KEM_XWING), scope="core", epochs=epochs, dropped=dropped, use="restored")
    add("reader-unknown-use", "A use this version doesn't know is read as in use, so a dropped epoch is refused (rule 32)", "wrong_recipient",
        header=header("kid core 2"), scope="core", epochs=epochs, dropped=dropped, use="logs")
    add("reader-kem-mismatch", "The epoch's key id with another KEM (rule 32)", "wrong_recipient", header=header("kid core 4", KEM_XWING), scope="core",
        epochs=epochs)
    add("reader-blob", "A blob opens only with an epoch of the scope the record naming it gives (rule 47)", header=header("kid profile 2"),
        scope="profile", epochs=epochs)
    add("reader-blob-relabelled", "A blob sealed to a profile epoch, named by a core record as core, is refused (rule 47)", "wrong_recipient",
        header=header("kid profile 2"), scope="core", epochs=epochs)

    def sylo(case_id: str, description: str, **inputs: Value) -> None:
        cases.add(case_id, description, "sylo_epochs", inputs, lambda: sylo_epochs(inputs), None)

    released = [epochs[0], epochs[1]]
    sylo("sylo-epochs-pinned", "Released secrets of core epochs 3 and 4, both listed by your Sylo's pinned last head: it opens with both (rule 32)",
         released=released, pinned=epochs)
    sylo("sylo-epochs-after-drop", "Once it pins a head that drops core epoch 3, your Sylo forgets that secret, whatever intent released it (rule 32)",
         released=released, pinned=epochs[1:])
    sylo("sylo-epochs-other-key", "A released secret for core epoch 3 whose key id isn't the one the pinned head lists for it: not opened with",
         released=[{**epochs[0], "kid": label("kid core 3 planted")}, epochs[1]], pinned=epochs)
    sylo("sylo-epochs-other-kem", "A released secret for core epoch 3 under another KEM than the pinned head lists: not opened with",
         released=[{**epochs[0], "kem": KEM_XWING}, epochs[1]], pinned=epochs)
    sylo("sylo-epochs-relabelled", "A released secret labelled profile epoch 2 whose key id and KEM are core epoch 4's: not opened with",
         released=[{**epochs[1], "scope": "profile", "epoch": 2}], pinned=epochs)
    sylo("sylo-epochs-none-listed", "Released secrets none of which the pinned head lists: your Sylo opens nothing", released=released,
         pinned=epochs[2:])

    handoff_cases(cases)

    def pushed(case_id: str, description: str, **inputs: Value) -> None:
        full = {"answer": "stored", "waited": 0, "chain": "none", **inputs}
        cases.add(case_id, description, "head_push", full, lambda: head_push(full), None)

    pushed("head-push-stored", "The backend stored the head: the device sends it to both objects (rule 22)")
    pushed("head-push-conflict-served", "head_conflict, and the chain fetched once more holds another head at that seq: the device signs again on top of it",
           answer="head_conflict", chain="other")
    pushed("head-push-conflict-false", "head_conflict with no such head served: sent to both objects anyway, and the person told", answer="head_conflict")
    pushed("head-push-refused", "Any other refusal: sent to both objects anyway, the person told, and posting goes on", answer="bundle_refused")
    pushed("head-push-refused-then-conflict", "A refusal after which the chain fetched once more holds another head at that seq: a conflict after all",
           answer="bundle_refused", chain="other")
    pushed("head-push-waiting", "No answer yet, 29999 ms in: the device keeps trying", answer=None, waited=HEAD_WAIT - 1)
    pushed("head-push-timeout", "No answer for 30000 ms: sent to both objects anyway, and the person told", answer=None, waited=HEAD_WAIT)
    pushed("head-push-unavailable-waiting", "unavailable is no refusal: the device keeps trying until the 30000 ms", answer="unavailable", waited=1000)
    pushed("head-push-timeout-conflict", "No answer for 30000 ms, and the chain fetched once more holds another head at that seq: signed again",
           answer="internal", waited=HEAD_WAIT, chain="other")
    pushed("head-push-lost-answer", "No answer for 30000 ms, and the chain fetched once more holds the device's own head: stored after all, so it is "
           "sent with nothing to tell the person", answer=None, waited=HEAD_WAIT, chain="own")
    pushed("head-push-fetch-failed", "No answer for 30000 ms, and the fetch once more fails or doesn't answer within them: no conflict, so sent "
           "anyway and the person told", answer=None, waited=HEAD_WAIT, chain="none")

    def restored(case_id: str, description: str, **inputs: Value) -> None:
        cases.add(case_id, description, "restore_use", inputs, lambda: restore_use(inputs), None)

    digest = sha256(b"backend-api restored blob")
    handoff = [{"id": "b1", "scope": "files", "digest": digest}]
    named = [{"id": "b1", "scope": "files"}, {"id": "b2", "scope": "files"}]
    restored("restore-blob", "A blob the hand-off names with these bytes, which a record the device holds names: opened as restored (rule 41)",
             id="b1", scope="files", digest=digest, handoff=handoff, named=named)
    restored("restore-blob-other-bytes", "Bytes that don't match the hand-off's digest: opened only as in use, so a dropped epoch refuses them",
             id="b1", scope="files", digest=sha256(b"backend-api planted blob"), handoff=handoff, named=named)
    restored("restore-blob-not-named", "A blob the hand-off names but no record the device holds does: opened only as in use (rule 41)", id="b1",
             scope="files", digest=digest, handoff=handoff, named=[{"id": "b2", "scope": "files"}])
    restored("restore-blob-other-scope", "A record names the blob in another scope than the hand-off: opened only as in use (rule 41)", id="b1",
             scope="core", digest=digest, handoff=handoff, named=[{"id": "b1", "scope": "core"}])
    restored("restore-blob-named-in-other-scope",
             "The hand-off names the blob in core, but the record the device holds names it in files: opened only as in use",
             id="b1", scope="core", digest=digest, handoff=[{"id": "b1", "scope": "core", "digest": digest}], named=[{"id": "b1", "scope": "files"}])
    restored("restore-blob-not-handed", "A blob a record names but the hand-off doesn't: opened only as in use (rule 41)", id="b2", scope="files",
             digest=digest, handoff=handoff, named=named)

    def keyed(case_id: str, description: str, error: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "replay", inputs, lambda: replay(inputs), error)

    body = sha256(b"backend-api rewrap body")
    keyed("replay-none", "No request was applied under this key: the route's checks run (rule 51.1)", kept=None, target="b1", body=body)
    keyed("replay-same", "A retried re-wrap, same blob and body: its first answer, and nothing changes (rule 51.1)",
          kept={"target": "b1", "body": body}, target="b1", body=body)
    keyed("replay-other-blob", "The key sent with the same body to another blob (rule 51.1)", "id_reused", kept={"target": "b1", "body": body},
          target="b2", body=body)
    keyed("replay-other-body", "The key sent to the same blob with another body (rules 39.1 and 51.1)", "id_reused",
          kept={"target": "b1", "body": body}, target="b1", body=sha256(b"backend-api other body"))
    keyed("replay-delete", "A retried blob delete names the same blob: its first answer (rule 52.1)", kept={"target": "b1", "body": sha256(b"")},
          target="b1", body=sha256(b""))
    keyed("replay-delete-then-body", "A blob delete's key sent again with a body for the same blob: another request, refused (rule 51.1)", "id_reused",
          kept={"target": "b1", "body": sha256(b"")}, target="b1", body=body)

    def context(case_id: str, description: str, error: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "reader_context", inputs, lambda: reader_context(inputs), error)

    answer = {"scope": "core", "kind": "memory", "id": "m1", "version": 3}
    context("reader-context-get", "A get_record answer for the address asked: the context comes from the request (rule 32)",
            request={"scope": "core", "kind": "memory", "id": "m1"}, answer=answer)
    context("reader-context-list", "A list_records answer: scope and kind from the request, each id from the answer (rule 32)",
            request={"scope": "core", "kind": "memory"}, answer={**answer, "id": "m7"})
    context("reader-context-relabelled-scope", "An answer relabelled with another scope is refused (rule 32)", "wrong_context",
            request={"scope": "core", "kind": "memory", "id": "m1"}, answer={**answer, "scope": "profile"})
    context("reader-context-relabelled-kind", "An answer relabelled with another kind is refused (rule 32)", "wrong_context",
            request={"scope": "core", "kind": "memory"}, answer={**answer, "kind": "instructions"})
    context("reader-context-other-id", "A get_record answer for another id is refused (rule 32)", "wrong_context",
            request={"scope": "core", "kind": "memory", "id": "m1"}, answer={**answer, "id": "m2"})


def context_cases(cases: Cases) -> None:
    def add(case_id: str, description: str, **inputs: Value) -> None:
        cases.add(case_id, description, "context", inputs, lambda: {"ctx": context(inputs)}, None)

    add("context-record", "A record context: use, scope, kind, id and version, keys in canonical order (rule 32)", use="record", scope="core",
        kind="memory", id="m1", version=1)
    add("context-record-routine", "A record context in a routine's scope, at the largest version", use="record", scope=ROUTINE,
        kind="state", id="s_1", version=MAX_INT)
    add("context-blob", "A blob context names its scope (rule 47)", use="blob", scope="files", id="b1")
    add("context-unlock-log", "An Unlock Log context names the account id as bytes (rule 67)", use="unlock-log", account=label("account"))


def log_cases(cases: Cases) -> None:
    account = label("account")
    entries: list[dict[str, Value]] = []
    hashes: list[bytes] = []
    writers = ["app", "backend", "service", "backend", "app"]
    for seq in range(1, 6):
        prev = hashes[-1] if hashes else None
        writer = writers[seq - 1]
        entry = {"seq": seq, "at": NOW + seq * 1000, "writer": writer, "prev": prev, "envelope": label(f"entry {seq}", 40 + seq)}
        entry["authenticated"] = writer == "app"
        entries.append(entry)
        hashes.append(log_hash(account, seq, entry["at"], writer, prev or b"", entry["envelope"]))

    def hash_case(case_id: str, description: str, entry: dict[str, Value], other: bytes = account) -> None:
        inputs = {"account": other, "seq": entry["seq"], "at": entry["at"], "writer": entry["writer"], "prev": entry["prev"] or b""}
        inputs["envelope"] = entry["envelope"]
        cases.add(case_id, description, "log_hash", inputs, lambda: {"hash": log_hash(**inputs)}, None)

    for seq in (3, 23, 24, 255, 256, 65535, 65536, 2**32 - 1, 2**32):
        pin_case = {"account": account, "seq": seq, "hash": hashes[2]}
        cases.add(f"log-pin-input-{seq}", f"What a device signs for a log pin at seq {seq}, each CBOR head length at its edge (rule 75)",
                  "log_pin_input", pin_case, lambda s=seq: {"input": log_pin_input(account, s, hashes[2])}, None)
        if seq > 3:
            far = {**entries[1], "seq": seq}
            hash_case(f"log-hash-seq-{seq}", f"An entry at seq {seq}, each CBOR head length at its edge (rule 66)", far)
    hash_case("log-hash-first", "The first entry hashes an empty prev (rule 66)", entries[0])
    hash_case("log-hash-second", "A later entry hashes the one before it (rule 66)", entries[1])
    hash_case("log-hash-other-account", "The account is part of the hash, so a log can't be spliced into another account's", entries[0],
              label("other account"))
    hash_case("log-hash-other-writer", "The writer is part of the hash, so it can't be relabelled after a log pin", {**entries[0], "writer": "service"})

    def head(seq: int) -> dict[str, Value]:
        return {"seq": seq, "hash": hashes[seq - 1]}

    pin_cases(cases, account, hashes)

    def add(
        case_id: str, description: str, chain: list[dict[str, Value]], error: str | None = None, because: str | None = None, **inputs: Value
    ) -> None:
        full_inputs = {"account": account, "kept": [], **inputs, "entries": chain}
        cases.add(case_id, description, "verify_log", full_inputs, lambda: verify_log(full_inputs), error, because)

    def carrying(entry: dict[str, Value], seq: int, digest: bytes | None = None, **changes: Value) -> dict[str, Value]:
        """An entry carrying a log pin; its signature verifies when a device wrote the entry, unless a case says otherwise."""
        changed = {**entry, **changes}
        signed = changes.get("pin_signed", changed["writer"] == "app" and changed["authenticated"])
        return {**changed, "pin": {"seq": seq, "hash": digest if digest is not None else hashes[seq - 1]}, "pin_signed": signed}

    forged = label("forged history")
    add("log-empty", "An empty log with no log pin: nothing to pin", [])
    add("log-first-page", "A first read from seq 1, up to the head: the log pin moves to the head", entries[:3], head=head(3))
    add("log-partial-page", "A page that stops before the head: the log pin moves to the page's last entry", entries[:2], head=head(5))
    add("log-after-pin", "Entries after the log pin, linking to it", entries[3:], pin=head(3), head=head(5))
    add("log-pin-is-head", "Nothing new: the log pin stays", [], pin=head(5), head=head(5))
    add("log-new-head-no-page", "A head past the log pin but no entries yet: the log pin stays", [], pin=head(3), head=head(5))
    add("log-unknown-writer", "A writer this version doesn't know is suspect, not a broken chain (rule 78)", [{**entries[0], "writer": "keyrelease"}],
        head={"seq": 1, "hash": log_hash(account, 1, entries[0]["at"], "keyrelease", b"", entries[0]["envelope"])})

    page = [entries[0], entries[1], carrying(entries[2], 1, writer="app", authenticated=True)]
    page_head = {"seq": 3, "hash": log_hash(account, 3, entries[2]["at"], "app", hashes[1], entries[2]["envelope"])}
    add("log-carried-pin-agrees", "A device's entry carrying a log pin that matches an earlier entry of the page (rule 72.3.3)", page, head=page_head)
    add("log-carried-pin-at-own-pin", "A device's entry carrying the device's own log pin", [carrying(entries[4], 4)], pin=head(4), head=head(5))
    add("log-carried-pin-kept", "A device's entry carrying a log pin that matches a hash the device kept", [carrying(entries[4], 2)], pin=head(4),
        kept=[head(1), head(2), head(3)], head=head(5))
    add("log-carried-pin-older-unknown", "A device's carried log pin older than anything the device kept isn't checked here", [carrying(entries[4], 1, forged)],
        pin=head(4), head=head(5))

    reproduction = [entries[0], entries[1], carrying(entries[2], 2, forged)]
    add("log-fork-relabelled-writer", "A device's signed log pin in an entry the backend labelled service still counts: a split view (rule 72.3.3)",
        [carrying(entries[2], 2, forged, pin_signed=True)], "log_fork", "carried", pin=head(2), head=head(3))
    add("log-fork-relabelled-backend", "A device's signed log pin in an entry the backend labelled backend still counts (rule 72.3.3)",
        [carrying(entries[3], 3, forged, pin_signed=True)], "log_fork", "carried", pin=head(3), head=head(4))
    unknown = carrying({**entries[4], "writer": "keyrelease"}, 4, forged, pin_signed=True)
    unknown_head = {"seq": 5, "hash": log_hash(account, 5, entries[4]["at"], "keyrelease", hashes[3], entries[4]["envelope"])}
    add("log-fork-unknown-writer", "A device's signed log pin in an entry with a writer this version doesn't know still counts (rule 72.3.3)",
        [unknown], "log_fork", "carried", pin=head(4), head=unknown_head)
    add("log-fork-own-append", "An entry the device appended, served with another hash than post_unlock_log answered (rule 72.3.4)", [entries[3]],
        "log_fork", "kept", pin=head(3), kept=[{"seq": 4, "hash": label("answered")}], head=head(5))
    add("log-own-append-appears", "The entry the device appended appears with the hash it was answered (rule 71)", entries[3:], pin=head(3),
        kept=[head(4)], head=head(5))
    add("log-stale-own-append", "A head before an entry the device appended: the backend dropped it (rule 72.1)", [], "log_stale", "kept entry",
        pin=head(3), kept=[head(5)], head=head(4))
    add("log-unsigned-pin-app", "A log pin whose signature doesn't verify counts for nothing, even in an authenticated app entry (rule 72.3.3)",
        [carrying(entries[4], 4, forged, pin_signed=False)], pin=head(4), head=head(5))
    add("log-forged-pin-service-fresh", "An unsigned log pin in a service entry counts for nothing, for a device with no log pin (rule 72.3.3)",
        reproduction, head=head(3))
    add("log-forged-pin-service-pinned", "An unsigned log pin in a service entry counts for nothing, for a device pinned before it (rule 72.3.3)",
        [carrying(entries[2], 2, forged)], pin=head(2), head=head(3))
    add("log-forged-pin-backend", "An unsigned log pin in a backend entry counts for nothing (rule 72.3.3)", [carrying(entries[3], 3, forged)], pin=head(3),
        head=head(4))
    add("log-forged-pin-unauthenticated-app", "An unsigned log pin in an unauthenticated app entry counts for nothing (rule 72.3.3)",
        [carrying(entries[4], 4, forged, authenticated=False)], pin=head(4), head=head(5))
    old_key, newer_key, listed_key = label("kid lost background"), label("kid phone background 2"), label("kid phone background 3")
    removed = carrying(entries[4], 4, forged, pin_signed=True, pin_signer={"by": old_key, "current": False})
    add("log-fork-removed-signer", "A disagreeing pin signed by a key the last head no longer lists: still a fork until the person sets it aside",
        [removed], "log_fork", "carried", pin=head(4), head=head(5))
    add("log-fork-dismissed-removed", "The same pin once the person set aside that key's pins on this device: the log goes on (rule 73)",
        [removed], pin=head(4), head=head(5), dismissed=[old_key])
    add("log-fork-dismissed-other", "The person set aside another key's pins: this one's still counts (rule 73)", [removed], "log_fork",
        "carried", pin=head(4), head=head(5), dismissed=[label("kid other")])
    later = carrying(entries[4], 4, forged, pin_signed=True, pin_signer={"by": newer_key, "current": False})
    add("log-fork-dismissed-same-device-other-key", "One key of a device set aside, then a pin by that device's next key, since replaced too: it "
        "still counts, since set-asides are by key, never by device (rule 73)", [later], "log_fork", "carried", pin=head(4), head=head(5),
        dismissed=[old_key])
    current = carrying(entries[4], 4, forged, pin_signed=True, pin_signer={"by": listed_key, "current": True})
    add("log-fork-dismissed-listed", "A key the last head lists can't be set aside: its disagreeing pin is still a fork, whatever the list (rule 73)",
        [current], "log_fork", "carried", pin=head(4), head=head(5), dismissed=[listed_key])
    ahead = carrying(entries[0], 1, pin_signed=True, pin_signer={"by": old_key, "current": False})
    add("log-dismissed-pin-ignored", "A set-aside key's pin counts for nothing, so even one at its own entry's seq breaks nothing (rule 72.3.3)", [ahead],
        head=head(1), dismissed=[old_key])

    add("log-stale-empty", "A log pin, and a log served as empty (rule 72.1)", [], "log_stale", pin=head(3))
    add("log-stale-shorter", "A head below the log pin: entries were removed from the end (rule 72.1)", [], "log_stale", pin=head(4), head=head(3))
    add("log-fork-head", "A head at the log pin's seq with another hash (rule 72.2)", [], "log_fork", pin=head(3),
        head={"seq": 3, "hash": label("rewritten")})
    rewritten = {**entries[3], "prev": label("rewritten")}
    add("log-fork-history", "The first entry after the log pin names another prev: history before it was rewritten (rule 72.3.2)", [rewritten],
        "log_fork", pin=head(3), head=head(5))
    split = [entries[0], entries[1], carrying(entries[2], 1, forged, writer="app", authenticated=True)]
    split_head = {"seq": 3, "hash": log_hash(account, 3, entries[2]["at"], "app", hashes[1], entries[2]["envelope"])}
    add("log-fork-carried-pin", "A device's carried log pin that disagrees with the page: a split view (rule 72.3.3)", split, "log_fork", "carried",
        head=split_head)
    add("log-fork-carried-own-pin", "A device's carried log pin at the device's log pin's seq, with another hash (rule 72.3.3)",
        [carrying(entries[4], 4, forged)], "log_fork", "carried", pin=head(4), head=head(5))
    add("log-fork-carried-kept", "A device's carried log pin that disagrees with a hash the device kept (rule 72.3.3)", [carrying(entries[4], 2, forged)],
        "log_fork", "carried", pin=head(4), kept=[head(2)], head=head(5))
    add("log-broken-carried-pin-future", "A device's carried log pin at the entry's own seq (rule 72.3.3)", [carrying(entries[0], 1)], "log_broken",
        "carried", head=head(1))
    add("log-broken-gap", "An entry removed from the middle leaves a gap in seq (rule 72.3.1)", [entries[0], entries[2]], "log_broken", head=head(3))
    add("log-broken-reordered", "Two entries swapped (rule 72.3.1)", [entries[0], entries[2], entries[1]], "log_broken", head=head(3))
    add("log-broken-repeated", "An entry served twice (rule 72.3.1)", [entries[0], entries[0]], "log_broken", head=head(2))
    add("log-broken-not-from-one", "A first read that doesn't start at seq 1 (rule 72.3.1)", entries[1:3], "log_broken", head=head(3))
    add("log-broken-not-after-pin", "A page that doesn't start just after the log pin (rule 72.3.1)", entries[4:], "log_broken", pin=head(3),
        head=head(5))
    add("log-broken-prev-on-first", "Seq 1 with a prev (rule 72.3.1)", [{**entries[0], "prev": label("x")}], "log_broken", head=head(1))
    add("log-broken-prev-missing", "Seq 2 without a prev (rule 72.3.1)", [entries[0], {**entries[1], "prev": None}], "log_broken", head=head(2))
    with_prev = {**entries[0], "prev": label("x")}
    add("log-broken-prev-on-first-only", "Seq 1 with a prev, the head hashed over it, so rule 72.3.1 alone refuses it", [with_prev], "log_broken",
        "prev present", head={"seq": 1, "hash": log_hash(account, 1, with_prev["at"], with_prev["writer"], with_prev["prev"], with_prev["envelope"])})
    without = {**entries[1], "prev": None}
    add("log-broken-prev-missing-only", "Seq 2 without a prev, the head hashed over none, so rule 72.3.1 alone refuses it", [entries[0], without],
        "log_broken", "prev present", head={"seq": 2, "hash": log_hash(account, 2, without["at"], without["writer"], b"", without["envelope"])})
    changed = {**entries[0], "envelope": entries[0]["envelope"][:-1] + b"\x00"}
    add("log-broken-envelope-changed", "A byte of an entry's envelope changed: the next entry's prev no longer matches (rule 72.3.2)",
        [changed, entries[1]], "log_broken", head=head(2))
    add("log-broken-writer-relabelled", "An entry's writer changed: the next entry's prev no longer matches (rule 72.3.2)",
        [{**entries[0], "writer": "backend"}, entries[1]], "log_broken", "prev", head=head(2))
    add("log-broken-at-changed", "An entry's time changed: the next entry's prev no longer matches (rule 72.3.2)",
        [{**entries[0], "at": entries[0]["at"] + 1}, entries[1]], "log_broken", head=head(2))
    add("log-broken-last-changed", "The last entry changed, so the head's hash isn't its hash (rule 72.4)", [entries[0], {**entries[1], "at": 1}],
        "log_broken", "the head", head=head(2))
    add("log-broken-past-head", "Entries past the served head (rule 72.4)", entries[:3], "log_broken", head=head(2))
    add("log-broken-entries-no-head", "Entries with no head (rule 72.4)", entries[:1], "log_broken", "no head")
    add("log-order-stale-before-fork", "A head below the log pin, whose entries also fork: staleness is reported first", [rewritten], "log_stale",
        pin=head(4), head=head(3))


RESTORE_KEY = label("restore key staging")
NEXT_RESTORE_KEY = label("restore key staging next")


def handoff_cases(cases: Cases) -> None:
    """Rule 41's hand-off: the restore key's signature over the pending request and every item, taken once."""
    account, request = label("account"), label("restore request", 16)
    records = [{"scope": "core", "kind": "memory", "id": "m1", "version": 4, "envelope": label("restored m1", 120)},
               {"scope": "profile", "kind": "card", "id": "p1", "version": 2, "envelope": label("restored p1", 90)}]
    blobs = [{"id": "b1", "scope": "files", "digest": sha256(b"backend-api restored blob")}]
    keys = [ed25519_public(RESTORE_KEY)]

    def digests(items: list[dict[str, Value]]) -> list[dict[str, Value]]:
        return [{**{k: v for k, v in item.items() if k != "envelope"}, "digest": sha256(item["envelope"])} for item in items]

    def signed(secret: bytes = RESTORE_KEY, items: list[dict[str, Value]] = records, blob_items: list[dict[str, Value]] = blobs,
               signed_for: bytes = account, env: str = ENV) -> dict[str, Value]:
        sig = ed25519_sign(secret, handoff_input(env, signed_for, request, digests(items), blob_items))
        return {"request": request, "records": items, "blobs": blob_items, "sig": sig}

    cases.add("handoff-input", "What the restore key signs: the account, the request id, each record's address, version and digest, each blob's id, "
              "scope and digest (rule 41)", "handoff_input", {"env": ENV, "account": account, "request": request, "records": digests(records), "blobs": blobs},
              lambda: {"input": handoff_input(ENV, account, request, digests(records), blobs)}, None)

    def add(case_id: str, description: str, handoff: dict[str, Value], error: str | None = None, because: str | None = None,
            **changes: Value) -> None:
        inputs = {"env": ENV, "keys": keys, "account": account, "pending": request, "handoff": handoff, **changes}
        cases.add(case_id, description, "verify_handoff", inputs, lambda: verify_handoff(inputs), error, because)

    good = signed()
    add("handoff-taken", "A hand-off for the pending request, signed by the build's restore key: its items open under a dropped epoch (rule 41)", good)
    add("handoff-next-key", "Signed by the second restore key a build carries while one replaces the other", signed(NEXT_RESTORE_KEY),
        keys=[*keys, ed25519_public(NEXT_RESTORE_KEY)])
    flipped = good["sig"][:40] + bytes([good["sig"][40] ^ 1]) + good["sig"][41:]
    add("handoff-bad-signature", "One bit of the signature changed (rule 41)", {**good, "sig": flipped}, "handoff_refused", "restore key")
    add("handoff-other-key", "Signed by a key the build doesn't carry, another environment's (rule 41)", signed(label("restore key production")),
        "handoff_refused", "restore key")
    add("handoff-other-request", "A hand-off for another request than the one the device has pending (rule 41)", good, "handoff_refused", "pending",
        pending=label("other restore request", 16))
    add("handoff-taken-already", "The same hand-off again, after the device took it and forgot its request: refused, so it opens once", good,
        "handoff_refused", "pending", pending=None)
    planted = {"scope": "core", "kind": "memory", "id": "m9", "version": 7, "envelope": label("planted m9", 120)}
    add("handoff-added-record", "A record added to the hand-off after it was signed: outside the signed list, so refused (rule 41)",
        {**good, "records": [*records, planted]}, "handoff_refused", "restore key")
    add("handoff-added-blob", "A blob added after it was signed (rule 41)", {**good, "blobs": [*blobs, {"id": "b9", "scope": "files", "digest": label("b9")}]},
        "handoff_refused", "restore key")
    changed = [{**records[0], "envelope": records[0]["envelope"][:-1] + b"\x00"}, records[1]]
    add("handoff-changed-envelope", "A byte of a record's envelope changed: its digest isn't the one signed (rule 41)", {**good, "records": changed},
        "handoff_refused", "restore key")
    add("handoff-changed-version", "A record's version changed after signing (rule 41)", {**good, "records": [{**records[0], "version": 5}, records[1]]},
        "handoff_refused", "restore key")
    add("handoff-other-account", "A hand-off signed for another account (rule 41)", signed(signed_for=label("other account")), "handoff_refused",
        "restore key")
    add("handoff-other-env", "A hand-off signed for the preview environment, checked at staging under the same key (rule 41)", signed(env="preview"),
        "handoff_refused", "restore key")
    preview_key = label("restore key preview")
    add("handoff-preview", "A hand-off signed for preview, with preview's restore key, checked at preview: taken", signed(preview_key, env="preview"),
        env="preview", keys=[ed25519_public(preview_key)])

    # Minor 3: the restore key's signature is checked as rule 13 says, as the service signature is.
    message = handoff_input(ENV, account, request, digests(records), blobs)
    scalar = _expand(RESTORE_KEY)[0]
    r_scalar = int.from_bytes(sha256(b"backend-api handoff mixed r"), "little") % L
    mixed_r = _compress(_add(_mul(r_scalar, G), _point(_small_order_points()[8])))
    mixed_k = int.from_bytes(hashlib.sha512(mixed_r + keys[0] + message).digest(), "little") % L
    mixed_sig = mixed_r + ((r_scalar + mixed_k * scalar) % L).to_bytes(32, "little")
    assert cofactored(keys[0], message, mixed_sig) and not cofactorless(keys[0], message, mixed_sig)
    add("handoff-mixed-order-r", "R = rB plus a point of order 8: only the cofactored equation holds, so the strict check refuses it (rule 13)",
        {**good, "sig": mixed_sig}, "handoff_refused", "restore key")
    identity = (1).to_bytes(32, "little")
    forged = _compress(_mul(4321, G)) + (4321).to_bytes(32, "little")
    assert cofactorless(identity, message, forged)
    add("handoff-small-order-key", "A restore key of small order (the identity) in the list, with which [S]B = R holds for any message: refused",
        {**good, "sig": forged}, "handoff_refused", "restore key", keys=[identity])
    negative_zero = bytes([1]) + bytes(30) + bytes([0x80])
    lenient_k = int.from_bytes(hashlib.sha512(negative_zero + keys[0] + message).digest(), "little") % L
    lenient_sig = negative_zero + (lenient_k * scalar % L).to_bytes(32, "little")
    assert cofactorless(keys[0], message, lenient_sig)
    add("handoff-r-negative-zero", "R the identity with its sign bit set, a non-canonical encoding, with S = k a: refused (rule 13)",
        {**good, "sig": lenient_sig}, "handoff_refused", "restore key")
    add("handoff-order-request-first", "Another request and a bad signature: the request is checked first", {**good, "sig": flipped}, "handoff_refused",
        "pending", pending=label("other restore request", 16))


def pin_cases(cases: Cases, account: bytes, hashes: list[bytes]) -> None:
    """Rule 75's signature on a carried log pin, against every head of the chain a device holds."""

    def secret(name: str) -> int:
        return int.from_bytes(label(f"es256 {name}"), "big") % N256

    def key(role: str, name: str, alg: str = "es256") -> dict[str, Value]:
        return {"role": role, "alg": alg, "pk": es256_public(secret(name))}

    phone, laptop = label("device phone", 16), label("device laptop", 16)
    phone_keys = [key("background", "phone background"), key("biometric", "phone biometric")]
    laptop_old = [key("background", "laptop background"), key("passcode", "laptop passcode")]
    laptop_new = [key("background", "laptop background 2"), key("passcode", "laptop passcode")]
    lost, odd = label("device lost", 16), [key("background", "odd background"), key("signing", "odd signing"), key("background", "odd alg", "es384")]
    heads = [
        {"devices": [{"id": phone, "keys": phone_keys}, {"id": lost, "keys": [key("background", "lost background")]},
                     {"id": laptop, "keys": laptop_old}]},
        {"devices": [{"id": phone, "keys": phone_keys}, {"id": laptop, "keys": laptop_new}, {"id": label("device odd", 16), "keys": odd}]},
    ]
    pin = {"seq": 3, "hash": hashes[2]}

    def signed(name: str, alg: str = "es256", **changes: Value) -> dict[str, Value]:
        """A pin signed by the named key over this account, seq and hash, then changed by `changes` (another seq, hash, sig or by)."""
        message = log_pin_input(changes.pop("account", account), changes.pop("signed_seq", pin["seq"]), changes.pop("signed_hash", pin["hash"]))
        return {**pin, "by": key_id(alg, es256_public(secret(name))), "sig": es256_sign(secret(name), message), **changes}

    def add(case_id: str, description: str, carried: dict[str, Value], chain: list[dict[str, Value]] = heads) -> None:
        inputs = {"account": account, "pin": carried, "heads": chain}
        cases.add(case_id, description, "log_pin_signed", inputs, lambda: log_pin_signed(inputs), None)

    add("pin-signed-background", "A pin signed with the background key of a device the last head lists: it counts (rule 75)", signed("phone background"))
    add("pin-signed-biometric", "A pin signed with a presence key, a biometric one: it counts too (rule 75)", signed("phone biometric"))
    add("pin-signed-passcode", "A pin signed with a passcode key: it counts", signed("laptop passcode"))
    add("pin-signed-removed-device", "A pin by a device a later head removed: it still counts, shown as not current (rule 75)", signed("lost background"))
    add("pin-signed-replaced-key", "A pin by a key its device has since replaced: it still counts, shown as not current (rule 75)",
        signed("laptop background"))
    add("pin-signed-later-head-only", "A pin by a key only a head the device doesn't hold lists: with the heads it holds, it counts for nothing, so it "
        "fetches newer heads before judging (rule 75)", signed("laptop background 2"), heads[:1])
    add("pin-signed-unknown-key", "A pin whose by no head lists counts for nothing (rule 75)", signed("stranger background"))
    add("pin-signed-unknown-role", "A pin by a key whose role isn't a known key's counts for nothing (crypto objects rule 58)", signed("odd signing"))
    add("pin-signed-unknown-alg", "A pin by a key whose alg isn't es256, its key id computed with that alg: not a known key, so it counts for nothing",
        signed("odd alg", "es384"))
    high = signed("phone background")
    high_s = (N256 - int.from_bytes(high["sig"][32:], "big")).to_bytes(32, "big")
    add("pin-signed-high-s", "A signature with a high s, n - s for the valid low one: refused, never fixed (crypto objects rule 15)",
        {**high, "sig": high["sig"][:32] + high_s})
    add("pin-signed-other-account", "A signature over another account's pin: it counts for nothing", signed("phone background", account=label("other")))
    add("pin-signed-other-seq", "A signature over another seq than the pin's", signed("phone background", signed_seq=4))
    add("pin-signed-other-hash", "A signature over another hash than the pin's", signed("phone background", signed_hash=hashes[1]))
    demoted = [{"devices": heads[0]["devices"]},
               {"devices": [{"id": phone, "keys": [phone_keys[0], {**phone_keys[1], "role": "signing"}]}, {"id": laptop, "keys": laptop_old}]}]
    add("pin-signed-demoted-key", "A key the last head lists only under a role that isn't a known key's: it counts, but isn't current",
        signed("phone biometric"), demoted)
    moved = [{"devices": heads[0]["devices"]},
             {"devices": [{"id": phone, "keys": [phone_keys[0]]}, {"id": laptop, "keys": [*laptop_old, phone_keys[1]]}]}]
    add("pin-signed-key-moved", "A key a later head lists under another device: the device is the latest head's that lists it", signed("phone biometric"),
        moved)
    good = signed("phone background")
    add("pin-signed-short", "A 63-byte signature counts for nothing", {**good, "sig": good["sig"][:63]})
    add("pin-signed-r-zero", "A signature with r = 0 counts for nothing", {**good, "sig": bytes(32) + good["sig"][32:]})


RELEASE_KEY = label("key-release service key")
PLACE_KEYS = {
    "edge-1": {"pk": ed25519_public(KEY_1), "caller": "edge"},
    "edge-2": {"pk": ed25519_public(KEY_2), "caller": "edge"},
    "release-1": {"pk": ed25519_public(RELEASE_KEY), "caller": "keyrelease"},
}


def place_token(env: str = ENV, key: str = "edge-1", secret: bytes = KEY_1, at: int = NOW, **parts: str) -> dict[str, Value]:
    """A place token as the edge answers it, signed as the edge signs one: `parts` holds country, and region and city where given."""
    country, region, city = parts.get("country", "ES"), parts.get("region"), parts.get("city")
    token: dict[str, Value] = {"country": country}
    token |= {name: value for name, value in (("region", region), ("city", city)) if value is not None}
    signature = ed25519_sign(secret, place_input(env, key, at, country, region, city).encode("utf-8"))
    return token | {"at": at, "key": key, "sig": b64u(signature)}


def place_cases(cases: Cases) -> None:
    for case_id, description, inputs in (
        ("place-input", "The 7 lines a place token's signature covers, with a region and a city (rule 141)",
         {"env": ENV, "key": "edge-1", "at": NOW, "country": "ES", "region": "Madrid", "city": "Madrid"}),
        ("place-input-country-only", "With neither a region nor a city: two empty last lines (rule 141)",
         {"env": ENV, "key": "edge-1", "at": NOW, "country": "ES"}),
        ("place-input-city-only", "With a city and no region: an empty sixth line (rule 141)",
         {"env": ENV, "key": "edge-1", "at": NOW, "country": "PT", "city": "Lisboa"}),
        ("place-input-production", "Another environment and key, a country Cloudflare didn't know, at 0 (rule 141)",
         {"env": "production", "key": "edge-2", "at": 0, "country": "XX"}),
    ):
        cases.add(case_id, description, "place_input", inputs, lambda i=inputs: {"input": place_input(**i)}, None)

    def add(case_id: str, description: str, token: dict[str, Value], error: str | None = None, because: str | None = None, **changes: Value) -> None:
        inputs = {"env": ENV, "keys": PLACE_KEYS, "now": NOW, "place": token, **changes}
        cases.add(case_id, description, "verify_place", inputs, lambda: verify_place(inputs), error, because)

    madrid = place_token(region="Comunidad de Madrid", city="Madrid")
    add("place-verifies", "A token the edge signed, with its region and city (rule 141)", madrid)
    add("place-country-only", "A token with neither a region nor a city (rule 141)", place_token(country="XX"))
    add("place-tor", "A token for a request from Tor, T1, with no region or city (rule 141)", place_token(country="T1"))
    add("place-second-key", "A token signed with the edge's second key (rules 14 and 141)", place_token(key="edge-2", secret=KEY_2, city="Porto"))
    add("place-non-ascii", "A city outside ASCII, its 64 code points the most a part holds (rule 141)", place_token(city="\u00e9" * 64))
    add("place-at-two-minutes-before", "Made exactly two minutes before now (rule 141)", madrid, now=NOW + PLACE_WINDOW)
    add("place-at-two-minutes-after", "Made exactly two minutes after now, by a clock ahead of the backend's (rule 141)", madrid, now=NOW - PLACE_WINDOW)
    refusal = "place_refused"
    add("place-too-old", "Made two minutes and a millisecond before now (rule 141)", madrid, refusal, "two minutes", now=NOW + PLACE_WINDOW + 1)
    add("place-too-new", "Made two minutes and a millisecond after now (rule 141)", madrid, refusal, "two minutes", now=NOW - PLACE_WINDOW - 1)
    release = place_token(key="release-1", secret=RELEASE_KEY)
    add("place-keyrelease-key", "Signed with a key the backend marks as the key-release Worker's (rules 14 and 141)", release, refusal, "edge's keys")
    stranger = place_token(key="edge-9", secret=label("unknown service key"))
    add("place-unknown-key", "Signed with a key of no caller the backend knows (rule 141)", stranger, refusal, "edge's keys")
    swapped = {**madrid, "sig": place_token(key="edge-1", city="Madrid")["sig"]}
    add("place-bad-signature", "A signature over another token's text (rule 141)", swapped, refusal, "doesn't verify")
    add("place-city-changed", "The city changed after signing (rule 141)", {**madrid, "city": "Toledo"}, refusal, "doesn't verify")
    no_region = {name: value for name, value in madrid.items() if name != "region"}
    add("place-region-dropped", "The region left out after signing (rule 141)", no_region, refusal, "doesn't verify")
    add("place-at-changed", "at moved a minute later after signing (rule 141)", {**madrid, "at": NOW + 60000}, refusal, "doesn't verify")
    add("place-key-renamed", "The key's name changed to another edge key after signing (rule 141)", {**madrid, "key": "edge-2"}, refusal, "doesn't verify")
    add("place-other-environment", "A token signed for production, checked in staging (rule 141)", place_token(env="production"), refusal,
        "doesn't verify")
    add("place-country-one", "A country of 1 character, signed so (rule 141)", place_token(country="E"), refusal, "shape")
    add("place-country-three", "A country of 3 characters, signed so (rule 141)", place_token(country="ESP"), refusal, "shape")
    add("place-country-lowercase", "A country in lowercase, signed so (rule 141)", place_token(country="es"), refusal, "shape")
    add("place-city-65", "A city of 65 code points, which the edge leaves out (rule 141)", place_token(city="a" * 65), refusal, "shape")
    add("place-region-empty", "An empty region, which the edge leaves out (rule 141)", place_token(region=""), refusal, "shape")
    add("place-city-control", "A city holding a control character, U+0085 (rule 141)", place_token(city="Saint\u0085Denis"), refusal, "shape")
    add("place-extra-member", "A member a token doesn't have (rule 141)", {**madrid, "ip": "192.0.2.1"}, refusal, "shape")
    no_sig = {name: value for name, value in madrid.items() if name != "sig"}
    add("place-no-sig", "A token without its signature (rule 141)", no_sig, refusal, "shape")
    short = from_b64u(madrid["sig"])
    assert short is not None
    add("place-sig-short", "A signature of 63 bytes (rule 141)", {**madrid, "sig": b64u(short[:63])}, refusal, "shape")
    add("place-at-text", "at written as text (rule 141)", {**madrid, "at": str(NOW)}, refusal, "shape")
    add("place-key-not-id", "A key name that isn't id text (rule 141)", {**madrid, "key": "edge 1"}, refusal, "shape")


def pairing_decode_cases(cases: Cases) -> None:
    """The pairing routes' requests (rules 127 to 137) and edge_place (rule 141), added in 1.6."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        cases.add(case_id, description, "decode_request", inputs, lambda: decode_request(inputs), error, because)

    service, app, joiner, keyrelease = "signature", "bearer", "none", "keyrelease"
    proof = b64u(label("request proof", 250))
    pairing = b64u(label("pairing", 16))
    share, ticket = b64u(label("share", 32)), b64u(label("ticket", 32))
    made = {"id": pairing, "kind": "device", "exp": NOW + 60000, "share": share}
    place = {"country": "DE", "region": "Berlin", "city": "Berlin", "at": NOW, "key": "edge-1", "sig": b64u(label("place signature", 64))}
    offer = {"ticket": ticket, "offer": b64u(b"sealed offer box"), "place": place}
    approval = {"transfer": b64u(b"sealed transfer box"), "device": b64u(label("new device", 16))}
    grant = b64u(b"signed web intent")
    base = f"/v1/pairings/{pairing}"
    find = "/v1/pairings/find/K7MP"

    add("decode-post-pairing", "POST /v1/pairings from an approver's app with its proof: the desktop app showing a code (rule 129)", credentials=app,
        method="POST", target="/v1/pairings", body=json_text(made), proof=proof)
    add("decode-post-pairing-joiner", "POST /v1/pairings from a joiner, with no credential and its ticket (rules 127 and 129)", credentials=joiner,
        method="POST", target="/v1/pairings", body=json_text({**made, "kind": "browser", "ticket": ticket}))
    add("decode-find-pairing", "GET /v1/pairings/find/{lookup} from an app (rule 130)", credentials=app, method="GET", target=find)
    add("decode-find-pairing-joiner", "GET /v1/pairings/find/{lookup} from a joiner (rule 130)", credentials=joiner, method="GET",
        target="/v1/pairings/find/2Z9A")
    add("decode-post-answer", "POST /v1/pairings/{pairing}/answer from an app with its proof (rule 131)", credentials=app, method="POST",
        target=f"{base}/answer", body=json_text({"share": share}), proof=proof)
    add("decode-post-offer", "POST /v1/pairings/{pairing}/offer from a joiner on its own pairing: no share (rule 132)", credentials=joiner,
        method="POST", target=f"{base}/offer", body=json_text(offer))
    add("decode-post-offer-share", "An offer with the joiner's share, as the responder to an approver's pairing (rule 132)", credentials=joiner,
        method="POST", target=f"{base}/offer", body=json_text({**offer, "share": share}))
    add("decode-post-offer-place-country-only", "A place token with a country alone (rule 141)", credentials=joiner, method="POST",
        target=f"{base}/offer", body=json_text({**offer, "place": {key: value for key, value in place.items() if key not in ("region", "city")}}))
    add("decode-post-offer-place-unshaped", "A place token's country of 3 characters passes here: its shape is verify_place's (rules 132.4 and 141)",
        credentials=joiner, method="POST", target=f"{base}/offer", body=json_text({**offer, "place": {**place, "country": "DEU"}}))
    add("decode-poll-pairing", "POST /v1/pairings/{pairing}/poll from a joiner (rule 133)", credentials=joiner, method="POST", target=f"{base}/poll",
        body=json_text({"ticket": ticket}))
    add("decode-get-pairing", "GET /v1/pairings/{pairing} from an app, with no proof: a read takes none (rule 137)", credentials=app, method="GET",
        target=base)
    add("decode-post-approval-device", "POST /v1/pairings/{pairing}/approval with the transfer and the new device's id (rule 136)", credentials=app,
        method="POST", target=f"{base}/approval", body=json_text(approval), proof=proof)
    add("decode-post-approval-grant", "An approval with the transfer and a browser's grant (rule 136)", credentials=app, method="POST",
        target=f"{base}/approval", body=json_text({"transfer": approval["transfer"], "grant": grant}), proof=proof)
    add("decode-post-approval-device-head", "An approval with the transfer, the new device's id and the signed head that adds it (rule 136, from 1.26)",
        credentials=app, method="POST", target=f"{base}/approval", body=json_text({**approval, "head": b64u(b"signed head")}), proof=proof)
    add("decode-post-approval-device-web", "An approval of a web entry: the transfer, the device's id, the head that adds it and `web` (rule 136, from 1.36)",
        credentials=app, method="POST", target=f"{base}/approval", body=json_text({**approval, "head": b64u(b"signed head"), "web": True}), proof=proof)
    add("decode-post-approval-both", "An approval with a device and a grant passes here; rule 136.3 refuses it against the pairing's kind",
        credentials=app, method="POST", target=f"{base}/approval", body=json_text({**approval, "grant": grant}), proof=proof)
    add("decode-delete-pairing", "DELETE /v1/pairings/{pairing} from an app with its proof (rule 137)", credentials=app, method="DELETE", target=base,
        proof=proof)

    for name, lookup, what in [
        ("3-symbols", "K7M", "3 symbols"),
        ("5-symbols", "K7MPQ", "5 symbols"),
        ("left-out-o", "K7MO", "an O, which the alphabet leaves out"),
        ("left-out-1", "K7M1", "a 1, which the alphabet leaves out"),
        ("lower-case", "k7mp", "lower case"),
    ]:
        add(f"decode-param-lookup-{name}", f"A lookup of {what} (rules 130 and 10.8)", "invalid_request", "path lookup", credentials=joiner,
            method="GET", target=f"/v1/pairings/find/{lookup}")
    for name, value, what in [("short", b64u(bytes(15)), "15 bytes"), ("long", b64u(bytes(17)), "17 bytes"), ("non-canonical", "A" * 21 + "B", "fill bits")]:
        add(f"decode-param-pairing-{name}", f"A pairing id of {what} (rule 10.8)", "invalid_request", "path pairing", credentials=joiner, method="POST",
            target=f"/v1/pairings/{value}/poll", body=json_text({"ticket": ticket}))

    for name, size in (("short", 31), ("long", 33)):
        add(f"decode-body-share-{name}", f"A share of {size} bytes (rule 131)", "invalid_request", "share breaks", credentials=app, method="POST",
            target=f"{base}/answer", body=json_text({"share": b64u(label("share", size))}), proof=proof)
        add(f"decode-body-ticket-{name}", f"A ticket of {size} bytes (rule 127)", "invalid_request", "ticket breaks", credentials=joiner, method="POST",
            target=f"{base}/poll", body=json_text({"ticket": b64u(label("ticket", size))}))
        add(f"decode-body-pairing-share-{name}", f"A new pairing's share of {size} bytes (rule 129)", "invalid_request", "share breaks",
            credentials=joiner, method="POST", target="/v1/pairings", body=json_text({**made, "share": b64u(label("share", size)), "ticket": ticket}))
        add(f"decode-body-pairing-ticket-{name}", f"A new pairing's ticket of {size} bytes (rule 127)", "invalid_request", "ticket breaks",
            credentials=joiner, method="POST", target="/v1/pairings", body=json_text({**made, "ticket": b64u(label("ticket", size))}))
    for name, body, what, because in [
        ("app-ticket", {**made, "ticket": ticket}, "an app's pairing with a ticket", "not exactly the listed members"),
        ("kind-unknown", {**made, "kind": "phone"}, "a kind rule 128 doesn't list", "kind breaks"),
        ("exp-text", {**made, "exp": str(NOW + 60000)}, "an exp written as text", "exp breaks"),
        ("exp-negative", {**made, "exp": -1}, "a negative exp", "exp breaks"),
        ("id-short", {**made, "id": b64u(bytes(15))}, "an id of 15 bytes", "id breaks"),
        ("no-share", {key: value for key, value in made.items() if key != "share"}, "no share", "not exactly the listed members"),
    ]:
        add(f"decode-body-post-pairing-{name}", f"A pairing with {what} (rules 129 and 10.9)", "invalid_request", because, credentials=app, method="POST",
            target="/v1/pairings", body=json_text(body), proof=proof)
    add("decode-body-post-pairing-joiner-no-ticket", "A joiner's pairing without its ticket (rules 127 and 10.9)", "invalid_request",
        "not exactly the listed members", credentials=joiner, method="POST", target="/v1/pairings", body=json_text(made))
    for name, body, what, because in [
        ("no-place", {key: value for key, value in offer.items() if key != "place"}, "no place", "not exactly the listed members"),
        ("no-ticket", {key: value for key, value in offer.items() if key != "ticket"}, "no ticket", "not exactly the listed members"),
        ("place-extra-member", {**offer, "place": {**place, "ip": "192.0.2.1"}}, "a place member rule 141 doesn't list", "place breaks"),
        ("place-no-country", {**offer, "place": {key: value for key, value in place.items() if key != "country"}}, "a place with no country",
         "place breaks"),
        ("place-sig-short", {**offer, "place": {**place, "sig": b64u(label("place signature", 63))}}, "a place signature of 63 bytes",
         "place breaks"),
        ("place-key-not-id", {**offer, "place": {**place, "key": "edge 1"}}, "a place key that isn't id text", "place breaks"),
        ("place-at-text", {**offer, "place": {**place, "at": str(NOW)}}, "a place time written as text", "place breaks"),
        ("place-city-number", {**offer, "place": {**place, "city": 7}}, "a number for the city", "place breaks"),
        ("place-text", {**offer, "place": "DE"}, "a place that isn't a map", "place breaks"),
        ("offer-empty", {**offer, "offer": ""}, "an offer of no bytes", "offer breaks"),
        ("share-short", {**offer, "share": b64u(label("share", 31))}, "a share of 31 bytes", "share breaks"),
    ]:
        add(f"decode-body-post-offer-{name}", f"An offer with {what} (rules 132, 141 and 10.9)", "invalid_request", because, credentials=joiner,
            method="POST", target=f"{base}/offer", body=json_text(body))
    for name, body, what, because in [
        ("neither", {"transfer": approval["transfer"]}, "neither a device nor a grant", "neither a device nor a grant"),
        ("no-transfer", {"device": approval["device"]}, "no transfer", "not exactly the listed members"),
        ("device-short", {**approval, "device": b64u(bytes(15))}, "a device id of 15 bytes", "device breaks"),
        ("head-without-device", {"transfer": approval["transfer"], "grant": grant, "head": b64u(b"signed head")}, "a head and no device",
         "a head without a device"),
        ("head-empty", {**approval, "head": ""}, "a head of no bytes", "head breaks"),
        ("extra-member", {**approval, "label": "Chrome on macOS"}, "a member its table doesn't list", "not exactly the listed members"),
        ("web-grant", {"transfer": approval["transfer"], "grant": grant, "web": True}, "`web` beside a grant, with no device (from 1.36)",
         "web without a device"),
        ("web-false", {**approval, "web": False}, "a `web` that is not true (from 1.36)", "web breaks"),
    ]:
        add(f"decode-body-post-approval-{name}", f"An approval with {what} (rules 136 and 10.9)", "invalid_request", because, credentials=app,
            method="POST", target=f"{base}/approval", body=json_text(body), proof=proof)
    add("decode-body-post-answer-extra-member", "An answer with a member its table doesn't list (rules 131 and 10.9)", "invalid_request",
        "not exactly the listed members", credentials=app, method="POST", target=f"{base}/answer", body=json_text({"share": share, "ticket": ticket}),
        proof=proof)
    add("decode-body-poll-share", "A poll with a share (rules 133 and 10.9)", "invalid_request", "not exactly the listed members", credentials=joiner,
        method="POST", target=f"{base}/poll", body=json_text({"ticket": ticket, "share": share}))

    for name, template, size, target, credentials, extra in [
        ("offer", {**offer, "offer": "$zeros"}, 8192, f"{base}/offer", joiner, {}),
        ("transfer", {**approval, "transfer": "$zeros"}, 2105344, f"{base}/approval", app, {"proof": proof}),
        ("grant", {"transfer": approval["transfer"], "grant": "$zeros"}, 4096, f"{base}/approval", app, {"proof": proof}),
    ]:
        add(f"decode-member-{name}-at-limit", f"A {name} of {size} bytes is accepted (rules 132 and 136)", credentials=credentials, method="POST",
            target=target, body=json_text(template), zeros=size, **extra)
        add(f"decode-member-{name}-over-limit", f"A {name} of {size + 1} bytes (rules 132, 136 and 10.9)", "invalid_request", f"{name} breaks",
            credentials=credentials, method="POST", target=target, body=json_text(template), zeros=size + 1, **extra)
    for name, target, credentials, body, limit, extra in [
        ("post-pairing", "/v1/pairings", joiner, {**made, "ticket": ticket}, 1024, {}),
        ("post-answer", f"{base}/answer", app, {"share": share}, 1024, {"proof": proof}),
        ("post-offer", f"{base}/offer", joiner, offer, 16384, {}),
        ("poll-pairing", f"{base}/poll", joiner, {"ticket": ticket}, 1024, {}),
        ("post-approval", f"{base}/approval", app, approval, 3145728, {"proof": proof}),
    ]:
        text = json_text(body)
        add(f"decode-{name}-body-at-limit", f"A {name.replace('-', ' ')} body of exactly {limit} bytes is accepted (rule 10.3)",
            credentials=credentials, method="POST", target=target, body=text, pad=limit - len(text), **extra)
        add(f"decode-{name}-body-over-limit", f"A {name.replace('-', ' ')} body of {limit + 1} bytes (rule 10.3)", "too_large",
            credentials=credentials, method="POST", target=target, body=text, pad=limit + 1 - len(text))
    add("decode-get-pairing-body", "A pairing read with a body: its limit is 0 (rule 10.3)", "too_large", credentials=app, method="GET", target=base,
        body="{}")
    add("decode-find-pairing-body", "A lookup with a body: its limit is 0 (rule 10.3)", "too_large", credentials=joiner, method="GET", target=find,
        body="{}")

    for name, credentials, method, target, extra in [
        ("app-offers", app, "POST", f"{base}/offer", {"body": json_text(offer)}),
        ("app-polls", app, "POST", f"{base}/poll", {"body": json_text({"ticket": ticket})}),
        ("edge-offers", service, "POST", f"{base}/offer", {"body": json_text(offer)}),
        ("edge-makes-pairing", service, "POST", "/v1/pairings", {"body": json_text(made)}),
        ("edge-finds-pairing", service, "GET", find, {}),
        ("keyrelease-polls", keyrelease, "POST", f"{base}/poll", {"body": json_text({"ticket": ticket})}),
        ("edge-reads-pairing", service, "GET", base, {}),
        ("edge-approves", service, "POST", f"{base}/approval", {"body": json_text(approval)}),
    ]:
        add(f"decode-caller-{name}", f"The route doesn't take a {CALLERS[credentials]} caller (rules 10.5 and 127)", "caller_not_allowed",
            credentials=credentials, method=method, target=target, **extra)
    for name, method, target, extra in [
        ("answer", "POST", f"{base}/answer", {"body": json_text({"share": share})}),
        ("read", "GET", base, {}),
        ("approve", "POST", f"{base}/approval", {"body": json_text(approval)}),
        ("decline", "DELETE", base, {}),
    ]:
        add(f"decode-joiner-{name}s", f"No credential on an app's pairing route: no joiner's request either (rules 9 and 10.4)", "unauthenticated",
            credentials=joiner, method=method, target=target, **extra)
    add("decode-credentials-both-offer", "A session token and a service signature on a joiner's route: both credentials (rule 10.4)",
        "unauthenticated", credentials="both", method="POST", target=f"{base}/offer", body=json_text(offer))
    add("decode-proof-on-joiner-request", "A joiner's request with Sylo-Proof: a joiner has no key the bundle lists (rules 10.8 and 85)",
        "invalid_request", "a proof where none is taken", credentials=joiner, method="POST", target="/v1/pairings",
        body=json_text({**made, "ticket": ticket}), proof=proof)
    add("decode-intent-on-joiner-request", "A joiner's request with Sylo-Intent (rule 10.8)", "invalid_request", "an intent", credentials=joiner,
        method="POST", target=f"{base}/poll", body=json_text({"ticket": ticket}), intent=INTENT_ID)
    add("decode-proof-on-find-pairing", "An app's lookup with Sylo-Proof: a read takes none (rules 10.8 and 85)", "invalid_request",
        "a proof where none is taken", credentials=app, method="GET", target=find, proof=proof)
    for name, method, target, body in [
        ("post-pairing", "POST", "/v1/pairings", json_text(made)),
        ("post-answer", "POST", f"{base}/answer", json_text({"share": share})),
        ("post-approval", "POST", f"{base}/approval", json_text(approval)),
        ("delete-pairing", "DELETE", base, None),
    ]:
        add(f"decode-proof-required-{name}", f"An app's {name.replace('-', ' ')} without Sylo-Proof (rules 85 and 86.1)", "proof_required",
            credentials=app, method=method, target=target, **({} if body is None else {"body": body}))
    add("decode-order-caller-before-body-joiner", "A malformed body on a joiner's route from an app: the caller is checked first (rule 10.5)",
        "caller_not_allowed", credentials=app, method="POST", target=f"{base}/poll", body="not json")
    add("decode-order-params-before-body-joiner", "A bad pairing id and a malformed body from a joiner: the path is checked first (rule 10.8)",
        "invalid_request", "path pairing", credentials=joiner, method="POST", target=f"/v1/pairings/{b64u(bytes(15))}/poll", body="not json")
    add("decode-order-body-before-proof-pairing", "A pairing body breaking its rules and no proof: the body is checked first (rule 10.9)",
        "invalid_request", "not exactly the listed members", credentials=app, method="POST", target="/v1/pairings", body=json_text({"id": pairing}))
    add("decode-not-found-put-pairing", "PUT on /v1/pairings: a pairing is made with POST (rule 10.2)", "not_found", credentials=joiner, method="PUT",
        target="/v1/pairings")
    add("decode-not-found-get-answer", "GET on a pairing's answer: no route has it (rule 10.2)", "not_found", credentials=app, method="GET",
        target=f"{base}/answer")
    add("decode-not-found-find-no-lookup", "A lookup's path without the lookup reads as a pairing id, which it isn't (rule 10.8)", "invalid_request",
        "path pairing", credentials=app, method="GET", target="/v1/pairings/find")
    add("decode-query-post-offer", "An offer with a query its route doesn't list (rule 3)", "invalid_request", "query", credentials=joiner,
        method="POST", target=f"{base}/offer?kind=device", body=json_text(offer))

    def edge(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        full_inputs = {"server": "edge", "credentials": "none", **inputs}
        cases.add(case_id, description, "decode_request", full_inputs, lambda: decode_request(full_inputs), error, because)

    edge("edge-place", "GET /v1/place with no credential and no body (rule 141)", method="GET", target="/v1/place")
    for credentials in ("bearer", "signature"):
        edge(f"edge-place-credentials-{credentials}", f"edge_place with a credential ({credentials}), which the edge's routes refuse (rules 90 and 141)",
             "invalid_request", "a credential", credentials=credentials, method="GET", target="/v1/place")
    edge("edge-place-body", "edge_place with a body: its limit is 0 (rule 10.3)", "too_large", method="GET", target="/v1/place", body="{}")
    edge("edge-place-query", "edge_place with a query it doesn't list (rule 3)", "invalid_request", "query", method="GET", target="/v1/place?city=x")
    edge("edge-place-post", "POST on /v1/place: no route has it (rule 10.2)", "not_found", method="POST", target="/v1/place", body="{}")
    edge("edge-place-at-backend", "edge_place sent to the backend, which has no such route (rule 141)", "not_found", server="backend", method="GET",
         target="/v1/place")


def pairing_step_cases(cases: Cases) -> None:
    """A pairing's states and times (rules 128 to 133, 136 and 137), added in 1.6."""

    def add(case_id: str, description: str, error: str | None = None, because: str | None = None, **inputs: Value) -> None:
        full = {"share": False, "same": False, **inputs}
        cases.add(case_id, description, "pairing_step", full, lambda: pairing_step(full), error, because)

    made = NOW - 10000
    exp = made + 60000
    approved = NOW - 5000

    def held(kind: str = "device", initiator: str = "joiner", state: str = "open", user: str = "same", ticket: str = "same", **more: Value) -> dict[str, Value]:
        pairing: dict[str, Value] = {"kind": kind, "initiator": initiator, "state": state, "exp": exp, "made": made}
        if state in ("approved", "claimed"):
            pairing["approved"] = approved
        pairing |= {"user": user, "ticket": ticket, **more}
        return pairing

    states = ("open", "answered", "offered", "approved", "claimed", "declined")

    # post_pairing (rule 129).
    for caller in ("app", "joiner"):
        add(f"pairing-make-{caller}", f"A new pairing from {'an app' if caller == 'app' else 'a joiner'}, its code for a minute, is open (rule 129)",
            route="post_pairing", caller=caller, pairing=None, now=NOW, exp=NOW + 60000)
    for name, ahead, error in [("30s", 30000, None), ("90s", 90000, None), ("29999ms", 29999, "stale_request"), ("90001ms", 90001, "stale_request"),
                               ("past", -1, "stale_request")]:
        add(f"pairing-make-exp-{name}", f"A pairing whose exp is {ahead} ms ahead (rule 129.1)", error, route="post_pairing", caller="joiner",
            pairing=None, now=NOW, exp=NOW + ahead)
    add("pairing-make-id-taken", "A pairing id taken before, whatever became of its pairing (rules 128 and 129.2)", "pairing_taken", route="post_pairing",
        caller="app", pairing=held(state="declined"), now=NOW, exp=NOW + 60000, same=True)
    add("pairing-make-id-taken-gone", "A pairing id whose pairing is past its time stays taken for a day (rules 128 and 129.2)", "pairing_taken",
        route="post_pairing", caller="joiner", pairing={**held(), "made": NOW - 400000, "exp": NOW - 340000}, now=NOW, exp=NOW + 60000)
    add("pairing-make-order-exp-before-id", "An exp out of range and an id taken: exp is checked first (rule 129)", "stale_request", route="post_pairing",
        caller="app", pairing=held(), now=NOW, exp=NOW + 120000)

    # find_pairing (rule 130).
    for initiator in ("joiner", "approver"):
        for caller in ("app", "joiner"):
            side = "approver" if caller == "app" else "joiner"
            error = "wrong_role" if side == initiator else None
            add(f"pairing-find-{initiator}-made-by-{caller}", f"An open pairing a {initiator} made, found by {'an app' if caller == 'app' else 'a joiner'} (rule 130)",
                error, route="find_pairing", caller=caller, pairing=held(initiator=initiator, user="none", ticket="none"), now=NOW)
    for state in states[1:]:
        add(f"pairing-find-{state}", f"A pairing that is {state}: the lookup finds it no more (rules 128 and 130)", "pairing_not_found",
            route="find_pairing", caller="app", pairing=held(state=state), now=NOW)
    add("pairing-find-at-exp", "A lookup at exp, when the code still works (rule 130)", route="find_pairing", caller="app", pairing=held(), now=exp)
    add("pairing-find-past-exp", "A lookup 1 ms past exp (rule 130)", "pairing_not_found", route="find_pairing", caller="app", pairing=held(), now=exp + 1)
    add("pairing-find-none", "A lookup no pairing holds (rule 130)", "pairing_not_found", route="find_pairing", caller="joiner", pairing=None, now=NOW)
    add("pairing-find-order-found-before-role", "A pairing past exp, on the caller's own side: not found comes first (rule 130)", "pairing_not_found",
        route="find_pairing", caller="joiner", pairing=held(), now=exp + 1)

    # post_answer (rule 131).
    add("pairing-answer", "The approver answers a joiner's open pairing (rule 131)", route="post_answer", caller="app",
        pairing=held(user="none", ticket="same"), now=NOW, share=True)
    add("pairing-answer-at-exp", "An answer at exp (rule 131)", route="post_answer", caller="app", pairing=held(user="none"), now=exp, share=True)
    add("pairing-answer-past-exp", "An answer 1 ms past exp (rule 131)", "pairing_not_found", route="post_answer", caller="app",
        pairing=held(user="none"), now=exp + 1, share=True)
    add("pairing-answer-none", "An answer to no pairing (rule 131)", "pairing_not_found", route="post_answer", caller="app", pairing=None, now=NOW,
        share=True)
    add("pairing-answer-approver-made", "An answer to a pairing an approver made (rule 131)", "wrong_role", route="post_answer", caller="app",
        pairing=held(initiator="approver", user="other"), now=NOW, share=True)
    for state in states[1:]:
        add(f"pairing-answer-again-{state}", f"The same share from the same user, the pairing {state}: answered as the first time (rule 131)",
            route="post_answer", caller="app", pairing=held(state=state), now=NOW, share=True, same=True)
        add(f"pairing-answer-other-share-{state}", f"Another share from the same user, the pairing {state} (rule 131)", "pairing_taken",
            route="post_answer", caller="app", pairing=held(state=state), now=NOW, share=True)
    add("pairing-answer-other-user", "The same share from another user, the pairing answered (rule 131)", "pairing_taken", route="post_answer",
        caller="app", pairing=held(state="answered", user="other"), now=NOW, share=True, same=True)
    add("pairing-answer-order-found-before-role", "An approver's pairing past exp: not found comes first (rule 131)", "pairing_not_found",
        route="post_answer", caller="app", pairing=held(initiator="approver"), now=exp + 1, share=True)
    add("pairing-answer-order-role-before-taken", "An approver's pairing already offered: wrong_role comes first (rule 131)", "wrong_role",
        route="post_answer", caller="app", pairing=held(initiator="approver", state="offered"), now=NOW, share=True)

    # post_offer (rule 132).
    add("pairing-offer-joiner-made", "The joiner offers once the approver answered its pairing (rule 132)", route="post_offer", caller="joiner",
        pairing=held(state="answered"), now=NOW)
    add("pairing-offer-joiner-made-past-exp", "On its own pairing the joiner may offer past exp: the code was used (rule 132)", route="post_offer",
        caller="joiner", pairing=held(state="answered"), now=exp + 60000)
    add("pairing-offer-joiner-made-open", "An offer before the approver answered (rule 132.2)", "wrong_state", route="post_offer", caller="joiner",
        pairing=held(), now=NOW)
    add("pairing-offer-joiner-made-share", "A share on the joiner's own pairing (rule 132.2)", "invalid_request", route="post_offer", caller="joiner",
        pairing=held(state="answered"), now=NOW, share=True)
    add("pairing-offer-joiner-made-other-ticket", "Another ticket on the joiner's pairing: as if it didn't exist (rules 127 and 132.1)",
        "pairing_not_found", route="post_offer", caller="joiner", pairing=held(state="answered", ticket="other"), now=NOW)
    add("pairing-offer-joiner-made-again", "The same offer again: answered as the first time (rule 132.2)", route="post_offer", caller="joiner",
        pairing=held(state="offered"), now=NOW, same=True)
    add("pairing-offer-joiner-made-other-offer", "Another offer once offered (rule 132.2)", "pairing_taken", route="post_offer", caller="joiner",
        pairing=held(state="offered"), now=NOW)
    for state in ("approved", "claimed", "declined"):
        add(f"pairing-offer-joiner-made-{state}", f"An offer to the joiner's pairing, {state} (rule 132.2)", "pairing_taken", route="post_offer",
            caller="joiner", pairing=held(state=state), now=NOW, same=True)
    add("pairing-offer-approver-made", "The joiner answers an approver's open pairing with its share and offer (rule 132)", route="post_offer",
        caller="joiner", pairing=held(initiator="approver", ticket="none"), now=NOW, share=True)
    add("pairing-offer-approver-made-at-exp", "An answering offer at exp (rule 132.3)", route="post_offer", caller="joiner",
        pairing=held(initiator="approver", ticket="none"), now=exp, share=True)
    add("pairing-offer-approver-made-past-exp", "An answering offer 1 ms past exp (rule 132.3)", "pairing_not_found", route="post_offer",
        caller="joiner", pairing=held(initiator="approver", ticket="none"), now=exp + 1, share=True)
    add("pairing-offer-approver-made-no-share", "An answering offer without a share (rule 132.3)", "invalid_request", route="post_offer",
        caller="joiner", pairing=held(initiator="approver", ticket="none"), now=NOW)
    add("pairing-offer-approver-made-again", "The same ticket, share and offer again: answered as the first time (rule 132.3)", route="post_offer",
        caller="joiner", pairing=held(initiator="approver", state="offered"), now=NOW, share=True, same=True)
    add("pairing-offer-approver-made-other-responder", "Another responder's offer once one offered (rules 128 and 132.3)", "pairing_taken",
        route="post_offer", caller="joiner", pairing=held(initiator="approver", state="offered", ticket="other"), now=NOW, share=True)
    for state in ("approved", "claimed", "declined"):
        add(f"pairing-offer-approver-made-{state}", f"An answering offer to an approver's pairing, {state} (rule 132.3)", "pairing_taken",
            route="post_offer", caller="joiner", pairing=held(initiator="approver", state=state), now=NOW, share=True, same=True)
    add("pairing-offer-none", "An offer to no pairing (rule 132.1)", "pairing_not_found", route="post_offer", caller="joiner", pairing=None, now=NOW,
        share=True)
    add("pairing-offer-gone", "An offer to a pairing 300000 ms after it was made (rule 128)", "pairing_not_found", route="post_offer", caller="joiner",
        pairing=held(state="answered"), now=made + 300000)
    add("pairing-offer-order-ticket-before-share", "Another ticket and a share on the joiner's pairing: not found comes first (rule 132)",
        "pairing_not_found", route="post_offer", caller="joiner", pairing=held(state="answered", ticket="other"), now=NOW, share=True)
    add("pairing-offer-order-share-before-state", "A share on the joiner's open pairing: the share is checked first (rule 132.2)", "invalid_request",
        route="post_offer", caller="joiner", pairing=held(), now=NOW, share=True)
    add("pairing-offer-order-share-before-exp", "No share on an approver's pairing past exp: the share is checked first (rule 132.3)",
        "invalid_request", route="post_offer", caller="joiner", pairing=held(initiator="approver", ticket="none"), now=exp + 1)
    add("pairing-offer-order-exp-before-taken", "An approver's pairing past exp and already offered: not found comes first (rule 132.3)",
        "pairing_not_found", route="post_offer", caller="joiner", pairing=held(initiator="approver", state="offered"), now=exp + 1, share=True)

    # poll_pairing (rule 133).
    for state in states:
        expected = "claimed" if state in ("approved", "claimed") else state
        add(f"pairing-poll-{state}", f"A poll of a pairing {state} leaves it {expected} (rule 133)", route="poll_pairing", caller="joiner",
            pairing=held(state=state), now=NOW)
    add("pairing-poll-other-ticket", "A poll with another ticket: as if the pairing didn't exist (rules 127 and 133)", "pairing_not_found",
        route="poll_pairing", caller="joiner", pairing=held(state="approved", ticket="other"), now=NOW)
    add("pairing-poll-no-ticket-held", "A poll of an approver's pairing no joiner offered to yet (rules 127 and 133)", "pairing_not_found",
        route="poll_pairing", caller="joiner", pairing=held(initiator="approver", ticket="none"), now=NOW)
    add("pairing-poll-none", "A poll of no pairing (rule 133)", "pairing_not_found", route="poll_pairing", caller="joiner", pairing=None, now=NOW)
    add("pairing-poll-before-claim-time", "A poll 119999 ms after the approval claims it (rule 128)", route="poll_pairing", caller="joiner",
        pairing=held(state="approved"), now=approved + 119999)
    add("pairing-poll-past-claim-time", "A poll 120000 ms after the approval: the pairing is gone (rule 128)", "pairing_not_found",
        route="poll_pairing", caller="joiner", pairing=held(state="claimed"), now=approved + 120000)
    add("pairing-poll-before-approval-time", "A poll 299999 ms after the pairing was made, not yet approved (rule 128)", route="poll_pairing",
        caller="joiner", pairing=held(state="offered"), now=made + 299999)
    add("pairing-poll-past-approval-time", "A poll 300000 ms after the pairing was made, never approved (rule 128)", "pairing_not_found",
        route="poll_pairing", caller="joiner", pairing=held(state="offered"), now=made + 300000)
    add("pairing-poll-declined-past-time", "A declined pairing is kept until it would have been deleted, then gone (rules 128 and 137)",
        "pairing_not_found", route="poll_pairing", caller="joiner", pairing=held(state="declined"), now=made + 300000)

    # get_pairing (rule 137).
    for state in states:
        add(f"pairing-get-{state}", f"The approver reads its pairing, {state} (rule 137)", route="get_pairing", caller="app", pairing=held(state=state),
            now=NOW)
    for user in ("other", "none"):
        add(f"pairing-get-user-{user}", f"A pairing bound to {'another user' if user == 'other' else 'no user'} (rule 137)", "pairing_not_found",
            route="get_pairing", caller="app", pairing=held(state="answered", user=user), now=NOW)
    add("pairing-get-gone", "A pairing past its time (rule 128)", "pairing_not_found", route="get_pairing", caller="app", pairing=held(state="offered"),
        now=made + 300000)

    # post_approval (rule 136).
    add("pairing-approve-device", "Approving an offered device's pairing with its device id (rule 136)", route="post_approval", caller="app",
        pairing=held(state="offered"), now=NOW, kind="device")
    add("pairing-approve-browser", "Approving an offered browser's pairing with its grant (rule 136)", route="post_approval", caller="app",
        pairing=held(kind="browser", state="offered"), now=NOW, kind="grant")
    add("pairing-approve-before-approval-time", "An approval 299999 ms after the pairing was made (rules 128 and 136.1)", route="post_approval",
        caller="app", pairing=held(state="offered"), now=made + 299999, kind="device")
    add("pairing-approve-past-approval-time", "An approval 300000 ms after the pairing was made (rules 128 and 136.1)", "pairing_not_found",
        route="post_approval", caller="app", pairing=held(state="offered"), now=made + 300000, kind="device")
    for user in ("other", "none"):
        add(f"pairing-approve-user-{user}", f"Approving a pairing bound to {'another user' if user == 'other' else 'no user'} (rule 136.1)",
            "pairing_not_found", route="post_approval", caller="app", pairing=held(state="offered", user=user), now=NOW, kind="device")
    add("pairing-approve-none", "Approving no pairing (rule 136.1)", "pairing_not_found", route="post_approval", caller="app", pairing=None, now=NOW,
        kind="device")
    add("pairing-approve-again", "The same approval again: answered as the first time (rule 136.2)", route="post_approval", caller="app",
        pairing=held(state="approved"), now=NOW, kind="device", same=True)
    add("pairing-approve-again-other-body", "Another approval of an approved pairing (rule 136.2)", "wrong_state", route="post_approval", caller="app",
        pairing=held(state="approved"), now=NOW, kind="device")
    for state in ("open", "answered", "claimed", "declined"):
        add(f"pairing-approve-{state}", f"Approving a pairing {state} (rule 136.2)", "wrong_state", route="post_approval", caller="app",
            pairing=held(state=state), now=NOW, kind="device", same=True)
    for kind, member, error in [("device", "grant", "invalid_request"), ("device", "both", "invalid_request"), ("browser", "device", "invalid_request"),
                                ("browser", "both", "invalid_request")]:
        add(f"pairing-approve-{kind}-with-{member}", f"A {kind}'s pairing approved with {member if member != 'both' else 'a device and a grant'} (rule 136.3)",
            error, route="post_approval", caller="app", pairing=held(kind=kind, state="offered"), now=NOW, kind=member)
    add("pairing-approve-order-found-before-state", "Another user's pairing, open: not found comes first (rule 136)", "pairing_not_found",
        route="post_approval", caller="app", pairing=held(user="other"), now=NOW, kind="device")
    add("pairing-approve-order-state-before-kind", "An open pairing approved with both members: the state is checked first (rule 136)", "wrong_state",
        route="post_approval", caller="app", pairing=held(), now=NOW, kind="both")
    add("pairing-approve-claim-time", "An approved pairing 120000 ms after its approval is gone (rule 128)", "pairing_not_found", route="post_approval",
        caller="app", pairing=held(state="approved"), now=approved + 120000, kind="device", same=True)

    # delete_pairing (rule 137).
    for state in states:
        add(f"pairing-decline-{state}", f"Declining a pairing {state} (rule 137)", route="delete_pairing", caller="app", pairing=held(state=state),
            now=NOW)
    for user in ("other", "none"):
        add(f"pairing-decline-user-{user}", f"Declining a pairing bound to {'another user' if user == 'other' else 'no user'} (rule 137)",
            "pairing_not_found", route="delete_pairing", caller="app", pairing=held(user=user), now=NOW)
    add("pairing-decline-gone", "Declining a declined pairing once it would have been deleted (rules 128 and 137)", "pairing_not_found",
        route="delete_pairing", caller="app", pairing=held(state="declined"), now=made + 300000)


def web_intent_cases(cases: Cases) -> None:
    """A browser's grant, a web intent (rules 83, 99 and 100), added in 1.6: its deposit's request, its activation and the read rules under it."""
    proof = b64u(label("request proof", 250))
    deposit_body = {"intent": b64u(b"signed web intent"), "deposit": b64u(b"deposit envelope")}
    cases.add("decode-put-deposit-web", "A grant's deposit, put by the approving device before it seals the transfer (rules 100 and 135)",
              "decode_request", {"credentials": "bearer", "method": "POST", "target": "/v1/deposits", "body": json_text(deposit_body), "proof": proof},
              lambda: decode_request({"credentials": "bearer", "method": "POST", "target": "/v1/deposits", "body": json_text(deposit_body),
                                      "proof": proof}), None)
    nonce = label("activation nonce", 16)
    base = {"time": str(NOW), "nonce": b64u(nonce), "at": NOW, "request_nonce": nonce}
    for receipt in (True, False):
        inputs = {"kind": "web", "receipt": receipt, **base}
        cases.add(f"activation-web-{'receipt' if receipt else 'no-receipt'}",
                  "Under a web intent, " + ("with the receipt of its release (rule 83)" if receipt else
                                            "with no receipt: verify_activation_request refuses it, not this check (rule 83.2)"),
                  "check_activation", inputs, lambda i=inputs: check_activation(i), None)

    granted = [{"scope": scope, "epoch": 5} for scope in ("core", "conversation", "connectors", "files")]

    def read(case_id: str, description: str, error: str | None = None, **inputs: Value) -> None:
        full = {"granted": granted, "reads": 1000000, **inputs}
        cases.add(case_id, description, "authorize_read", full, lambda: authorize_read(full), error)

    for scope in ("core", "conversation", "connectors", "files"):
        read(f"read-web-{scope}", f"A grant's {scope} records in the epoch it names are served (rules 57 and 58)", used=0, scope=scope, epochs=[5, 5])
    read("read-web-newer-epoch", "A record sealed to an epoch newer than the grant names is withheld: no renewals (rule 57.2)", used=0, scope="core",
         epochs=[6, 5])
    read("read-web-vault", "A grant never names vault (rule 57.1)", "not_in_intent", used=0, scope="vault", epochs=[5])
    read("read-web-profile", "A grant the apps write names no profile (rule 57.1)", "not_in_intent", used=0, scope="profile", epochs=[5])
    read("read-web-routine", "A grant names no routine's scope (rule 57.1)", "not_in_intent", used=0, scope=ROUTINE, epochs=[1])
    read("read-web-budget-spent", "A grant's read budget is its whole life's (rule 58)", "read_budget_exhausted", used=1000000, scope="core",
         epochs=[5])
    read("read-web-blob-newer-epoch", "A blob sealed to a newer epoch than the grant names (rule 60)", "epoch_not_granted", used=0, scope="files",
         epochs=[6], blob=True)


def build() -> dict[str, Value]:
    self_test()
    cases = Cases()
    string_cases(cases)
    sign_cases(cases)
    verify_cases(cases)
    decode_cases(cases)
    deposit_cases(cases)
    push_cases(cases)
    feedback_cases(cases)
    deletion_cases(cases)
    join_notice_cases(cases)
    people_cases(cases)
    contacts_cases(cases)
    person_record_cases(cases)
    edge_cases(cases)
    activation_cases(cases)
    read_cases(cases)
    changeset_cases(cases)
    write_cases(cases)
    epoch_cases(cases)
    envelope_cases(cases)
    reader_cases(cases)
    context_cases(cases)
    log_cases(cases)
    place_cases(cases)
    pairing_decode_cases(cases)
    pairing_step_cases(cases)
    web_intent_cases(cases)
    return {"$schema": "../vectors.schema.json", "spec": SPEC, "version": VERSION, "cases": cases.cases}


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
