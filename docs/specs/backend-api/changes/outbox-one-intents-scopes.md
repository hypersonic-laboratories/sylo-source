# Your Sylo's outbox sends one intent's scopes in a changeset

- **PR:** #6359, and #6339 for the head read again and the put tried again
- **Rules:** 40 amended in place, and the client protocol's rule 67 (no new rule number, route, member or error code; the vectors are unchanged)

A changeset of your Sylo's outbox holds changes of `conversation` and `core` under the session's intent, or of one other scope under an intent that names it. Each goes in its
own order, with its own changeset and next try. What waits for an intent (a song's `track`, a `playlist`, both of scope `files`) holds up nothing else, and is told to no client.
A put that waited past the turn of its scope's epoch is sealed again at its version. That turn may be one your Sylo hasn't seen: refused `wrong_epoch`, it reads the account's
newer heads before it takes the refusal, and its changes wait while it can't or while those heads don't verify, so nothing is dropped for a turn. A change your Sylo can't read, or can't open to seal again,
is set aside and reported once. One it couldn't open is tried again each time keys come, one it couldn't read when the store is next opened.

Why: the outbox took only `conversation` and `core`, and music queued its records there under `files`. The first song kept stopped every change behind it: messages, notes and
the deletes of erased messages waited, with no word that the history lagged. Storages already in that state send what they hold at the first try, in order.

The backend is unchanged: it takes any record kind in a scope the intent names (rule 62), and refuses a changeset that mixes scopes no one intent names.
