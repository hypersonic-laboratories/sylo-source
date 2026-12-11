# A session another program is writing says so

- **PR:** #3470
- **Rules:** 844 amended in place (the `remote_sessions` entry); capability `remote_elsewhere` (`CAPS`), no new minor, no new frame and no new rule number; device-host change `host-readiness`; deep-gated

A `remote_sessions` entry may carry `elsewhere`: `{ program? }`, set when the computer's Claude Code program has another process writing that session now. `program` is one of `terminal`, `claude_app`, `ide` and `rs`, and absent when the computer cannot name it. It is a word the computer chose from a fixed list, never an argument or a window title.
A send, a typed word, a start from it or a carry on into a session with `elsewhere` is refused `not_allowed` with the detail `running_elsewhere`; reading and following stay allowed. When the other program stops, the next list drops `elsewhere`.
A connection that does not say `remote_elsewhere` in its `hello` is sent the list without `elsewhere`, the rest as it was.
