# A service request names its body's digest in a header

- **PR:** (this PR)
- **Rules:** 11 and 15 amended in place (no new rule number, route or error code; the signed string of rule 12 and every vector are unchanged, and the vector file stays at 1.77)

A service request's signature covers the SHA-256 of its body, but nothing in its headers said what that digest is, so the backend had to read the body,
up to the route's limit (6 MiB for a changeset, 64 MiB for a blob), before it could tell a signed request from a forged one. `Sylo-Body-Digest` now carries
that digest. The backend checks the signature over it, the time, the nonce and the account before it keeps a byte of the body, then refuses a body that isn't
the one the digest names with `bad_signature`.

The header needs no signature of its own: it is line 10 of the signed string, so a changed one fails the signature. A backend from before this change ignores it, and
the backend takes a request without it as it did, so the backend and its callers (the edge, the key-release Worker, the review page) deploy in any order.
Requiring it, once no caller from before is left, is a later change.

App and host requests are unchanged, and the header means nothing on one.
