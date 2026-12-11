# A Sylo on the person's computer counts its own store in the usage answer

- **PR:** #2340
- **Rules:** 956 (amended in place; no new rule number, no wire change, no new capability, no client protocol minor; the home spec 1.32 carries the count)

A computer's Sylo answered `usage_get` with `used` for the account's backups and vault at the backend, while the answer's `parts` came from its own
rows, so nothing it kept was in the total: a clip of 6 MB showed as Photos and video cut to the backend's 1.6 MB. It now answers as a cloud Sylo
does, from its own store: `used` is the bytes the store holds by the backend's count and what only the object holds, split into the same five
parts, against `limit`, the plan's storage. `local`, which no server sent, is not sent, and no save at home waits for room under `limit`, as the
computer's disk is the only limit there. A client reads the same frame as before.
