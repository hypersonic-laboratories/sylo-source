# A standalone server's pairing holds a person taken off its list as their renewal does

- **PR:** #6246
- **Rules:** 228 amended in place, with its paragraph in the Security considerations (no new rule number, route, member or error code; the vectors are unchanged and the vector file stays at 1.76; deep-gated)

On a standalone deployment, a user whose address its list no longer holds gets no session from a pairing, as they get none from a renewal. The
session a pairing gives is a sign-in's (rule 18), and the list was looked at only by the sign-in routes: a person taken off it, whose device still
held a token from before the restart that applied the list, could approve a new device, which then got a session and a fresh token, and with it
approve the next.

`post_approval` (rule 136) refuses such a user `unauthenticated`, after rule 10 and before its own checks, as a request of an ended session is
refused, and ends the session the request came with as a renewal ends one; nothing of the pairing changes. `poll_pairing` (rule 133) gives their
joiner no session: the first claim makes the pairing `claimed` with no `session`, as a lapsed web entry's claim does (rule 148), and a later poll
of a pairing claimed before the restart ends the session that claim gave and answers none. A session the pairing did not meet, the approving
device's own when its joiner claims, ends at its renewal as before.

Why: taking an address off the list ended that person's sessions only as each one renewed, and a chain of pairings could keep one live for as
long as the person kept adding devices.

Clients are unchanged: `unauthenticated` is the answer every app request of an ended session gets, and a claim with no `session` is one a joiner
already reads (rule 148). Nothing changes on any other deployment, which has no list.
