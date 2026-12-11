# A send the person asked for reaches a session that does not ask before it acts

- **PR:** #2943
- **Rules:** 64 amended in place (a paragraph for `asked`); 36 step 4 (the origin check) and the op table's `code_session_send` row gain `asked`; no new rule number, op or code, and no client protocol minor or capability (an argument of the host and edge link, like `last` of `code_session_read` and `words` of `code_sessions`); lab behaviour of the Remote edge only

A session of the person's own that skips the program's questions (a Mac session started in `bypassPermissions` or `auto`) refused every `code_session_send` as `unguarded`, so Sylo could not put words into it even when the person asked it to. `code_session_send` takes an optional `asked`, a flag, appended last after `check`, so no position given before it moves.

- **With `asked`.** The send is not held to the guard (the session's mode and the folders added to it) and to nothing else: reach (rule 62), the folder setting and its Ask, `moved`, `ended`, `closed`, the check that the session's inbox is its own, the `key` and `check` of a once-only write, the attachments and the limits of `text` all stand. In the host it is the one send, `begin_send`, with the guard `Guard::Asked`; only the `Guard::Checked` branch asks `guarded`.
- **Without `asked`,** the answer is byte for byte what it was.
- **Origin.** The host refuses `asked` to any origin but `turn` (rule 36, step 4), beside the person-only ops: a task's, a routine's and outside work's send never carries it. `code_session_type`, `code_send` and every other op refuse the argument (`invalid_args`).
- **The security floor.** The host cannot tell an asserted ask from a model's call: both reach it from your Sylo over the authenticated link as `turn`. Your Sylo is the boundary, as for `code_session_type` (`personOnly`) and a run's tool requests (rule 59). The edge sets `asked` for a send into a session of the person's own, only from a turn of the person's own that read nothing from outside, and only when the person's own message asked for words to be sent. That edge side is not part of this change.
- **An older host** answers `invalid_args`, having written nothing (the key of a once-only write is recorded after the guard); the edge then sends again without it and remembers that per connection, as it does for `words`, so the old refusal stands.
- **Reach.** A host takes the argument only after it is released: the desktop app a person runs has to be a build of this change.

Vectors: `check_args` for `asked` (true, with a `key`, false, and on `code_session_type` and `code_send`) and `decide` for a send carrying it from a turn, a task, a routine and outside work.
