# A standalone server's sign-in codes are letters, and every other deployment's digits

- **PR:** #6218
- **Rules:** 228 amended in place, with a paragraph in the Security considerations (no new rule number, route, member or error code; the vectors are unchanged and the vector file stays at 1.76; sign-in sits outside the `/v1/` table; deep-gated)

A standalone deployment's sign-in codes are of another type than every other deployment's: 8 letters, each drawn uniformly from the 20 consonants
`BCDFGHJKMNPQRSTVWXYZ` (no vowel, so no code spells a word; no L, which reads as I or 1; 20^8 codes, over 2^34), shown as two groups of four
(`BCDF-GHJK`) in the line its output holds for a code and in its sign-in email, and sent to `/auth/email/verify` as the 8 letters alone, in
capitals. Each deployment makes and takes its own type alone, never both: a standalone server's verify refuses a code of any other shape, 6 digits
among them, as `invalid_request` before it reads any challenge, so a listed and an unlisted address are answered alike and no try is counted, and
every other deployment refuses a letter code the same way, as it refused any code that wasn't 6 digits before. The review sign-in's fixed code
stays 6 digits: no standalone deployment takes one. Our own deployments' sign-in emails are unchanged, byte for byte.

Why: someone talked into pinning the app to a stranger's server could otherwise be led to type into it the 6-digit code Sylo's own service emailed
them, which that server, passing the person's sign-in on to Sylo's backend, would use to sign in there as them. With no digit in a standalone
server's codes, an app pinned to a server refuses to send it any text holding a digit of any script, whole or in part, and says why, so it can't be
handed such a code, nor one dressed as a letter code ("BC" and the 6 digits).

A server and an app from before this change don't sign each other in: an earlier app pinned to a server sends it 6 digits, which this server
refuses, and this app sends an earlier server 8 letters, which it refuses. Both are updated together.
