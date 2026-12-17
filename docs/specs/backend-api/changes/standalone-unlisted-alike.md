# A standalone server answers an unlisted address's asks and tries as it does a listed one's

- **PR:** #6220
- **Rules:** 228 amended in place, with its paragraph in the Security considerations (no new rule number, route, member or error code; the vectors are unchanged and the vector file stays at 1.76; sign-in sits outside the `/v1/` table; deep-gated)

A standalone deployment's start counts an ask for an address its list doesn't hold against the address itself, in memory, as it counts a listed
address's, so a listed and an unlisted address meet `rate_limited` on the same ask with the same `Retry-After`. Before, the unlisted address's count
was taken back, so it never met its own limit. Nothing is kept or sent for it, as before.

A code tried for an unlisted address's challenge is answered as one tried for a row would be: `wrong_code` until the millisecond 600000 ms after
the start, its fifth wrong code the last, and `code_expired` after; two tries at once count as two. Before, such a challenge never burned, lived
until the end of the minute ten minutes on, and read `code_expired` after any restart. The challenge is still 16 bytes kept nowhere, but it now
carries the time it was made, under a key the server keeps with its other secrets, so it outlives a restart; the wrong codes tried on it are
counted in memory, which a restart empties.

What still tells a listed address from an unlisted one is in the Security considerations: the time a start takes, the database's day of 10 codes
once the counts in memory start afresh, a sender's refusal, the backend's own hour and day, and a restart or a flood of other challenges emptying
an unlisted challenge's count.

Why: on a server of a person's own, which only the people on its list may sign in to, a stranger could learn whether an address is on the list
with two requests and a ten-minute wait, or seven requests at once, which links a person to the server's address.

Clients are unchanged: the answers' shapes and codes are the ones they already read. Nothing changes on any other deployment.
