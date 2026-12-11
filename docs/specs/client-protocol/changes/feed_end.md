# The feed says how its last update ended, so a failed update is never told as nothing new

- **PR:** #3075
- **Rules:** 327 and 330 (amended in place; no new rule number, no client protocol minor)

Capability `feed_end`. The `feed` marker (rule 327) may carry `ended`, how the update that began at `lastAt` ended: `posts` (it kept at least one post), `nothing` (it ran to its end and wrote none: the shared pool held nothing the person has not seen, or the readers wrote none) or `failed` (it did not finish: no model, no plan, the day's money or the keys gone, a throw, or an update given up on or never started). It is told once the update is over (`generating` false) and only while that update is still the last one that began, so a device is never told how an earlier update ended; it is kept as a time and a word, content-free. A connection that did not say `feed_end` in its `hello` is sent the marker without `ended`.

A device says "Nothing new right now" only for `nothing` (or when it is not told, as before); for `failed` a pull says it could not finish, with a way to ask again, and the update the app asked for on opening says nothing.

No minor changes: the minors closed at 1.273. The lowering is one entry of `CAP_LOWERINGS` (`feed_end`), applied by `encodeServerFrame` with the connection's `Speech`.
