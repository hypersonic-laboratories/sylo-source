# A standalone server shuts a person taken off its list out at the restart that applies it

- **PR:** #6256
- **Rules:** 228 amended in place, with its paragraph in the Security considerations (no new rule number, route, member or error code; the vectors are unchanged and the vector file stays at 1.76; deep-gated)

On a standalone deployment, the start that applies the list of who may sign in ends, before it serves anything, every live session of a user whose
address the list doesn't hold, of every kind (a sign-in's, a device's or a browser's from a pairing, a web device's, and a dev user's, who has no
address), as a renewal ends one: revoked, so a later start whose list holds the address again brings none back. Every app request asks for a live
session (rule 18), so from that start the backend refuses each token of theirs `unauthenticated`. Its edge takes no session or purge token whose
`iat` is before the server's latest start, which the server's configuration gives it: a connection offering one is refused as one offering a token
that is not valid (rule 17), and a purge token issued before it is `unauthenticated` (rule 122). Nothing is checked per request.

Why: the list is read only as the server starts, and a person taken off it was cut off only as each of their devices next renewed a token or tried
to add a device. Until then the backend took a token from before the restart for up to its 15 minutes, the edge took it at a connection, which then
stayed open with no bound while their Sylo worked on the model key of whoever runs the server, and a device that asked for no token kept its
session, which a later start listing the address again brought back.

Clients are unchanged. After any start, a device's token from before it is refused at its next connection, and a phone gets a new one from its
session and connects again, as it does when the edge refuses a token whose time is good: it reads an upgrade refused once the edge's health check
answers as a token that may have been refused. Nobody listed signs in again. A removed person's renewal is refused `unauthenticated`, as an ended
session's is. Nothing changes on any other deployment, which has no list and whose edge takes a token of any age within its time.
