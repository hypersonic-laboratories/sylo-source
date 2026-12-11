# Words your Sylo gives a session are not drawn as the person's own

- **PR:** #3273
- **Rules:** 64 amended in place (a paragraph for `person`); the op table's `code_session_type` row gains `person`, last; the keys of `said.json` (change `host-send-once`) gain a `person` member; no new rule number, op or code, and no client protocol minor or capability (an argument of the host and edge link, like `asked` of `code_session_send`)

The host draws a peer message that a send key names as the person's own words (a text block `by: "person"` with the key), because a send into a running session comes back from the program wrapped as a peer's. Your Sylo's own words, which the lab mode gives a session as `code_session_type` (change `lab-sylo-types-words`), reach the same key, so they were drawn as the person's too. `code_session_type` takes an optional `person`, a flag, appended last after `check`.

- **With `person`.** The words are the person's own, typed on their device. The host keeps `person: true` in the key's entry of `said.json` beside the digest of the words; the transcript that comes back with them is drawn as the person's, as before.
- **Without it,** the words are not the person's: an entry that says nothing (every entry written before this change, a run's, a send's) is `person: false`. The block that comes back is still unwrapped and still carries the key, so the send's delivery settles and a "Sending" for it ends, but it is `by: "sylo"`, which the apps draw as your Sylo's, never as the person's. A body no key names stays an envelope. A host that cannot say who wrote the words never writes the person's name on them.
- **Ops.** Only `code_session_type` takes it; `code_session_send`, `code_send` and every other op refuse it (`invalid_args`). A flag is true or left out. The answer, the key's once-only write and the guard are as they were.
- **The security floor.** The host cannot tell an asserted flag from a model's call: both reach it from your Sylo over the authenticated link as `turn`. Your Sylo is the boundary, as for `code_session_type` itself (`personOnly`) and `asked`. The edge sets `person` only for words a device's own frame gave (the call it already marks `person` for `Hosts`), never from a field a device or a command names, and drops any `person` its caller put in the arguments.
- **An older host** answers `invalid_args`, having written nothing; the edge then sends again without it and remembers that per connection, as it does for `asked`, so such a host keeps the way it drew words before.
- **Reach.** A host takes the argument only after it is released: the desktop app a person runs has to be a build of this change.

Vectors: `check_args` for `person` (true with a key, false, and on `code_session_send`).
