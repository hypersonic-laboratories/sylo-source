# The session list is the computer's own, by session id

- **PR:** #4122
- **Rules:** rules 1084 to 1086 (the `list` channel and its `data_sessions` frame) amended in place; capability `data_list_whole` (`CAPS`), no new minor, frame or rule number; device-host change `host-sessions-are-claudes`; deep-gated

On a connection that said `data_list_whole`:
- a `data_sessions` row never names a run: `run` and `resumes` are not sent, and the session id is the key;
- a row may say `program` (`claude` or `codex`), `writer` (`host`: that computer holds its input, `peer`: another program on it is live in the session, `none`: nothing is, so a send resumes it) and `startedMs`;
- a `full` frame is the whole truth for that computer: a device replaces every row of it and drops none other than by a `removes`. The computer never leaves a live session out of one.
A connection that did not say it is sent rows as before (the three new members are left out), and `remote_list` on the tool plane still lists the runs the server kept, for apps from before. A connection that said it is answered `remote_list` with the computers' sessions alone: the server's own run records no longer feed any list it shows.
