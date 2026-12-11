# A session read can follow the session

- **PR:** #2396
- **Rules:** 844 amended in place (`remote_read`, `remote_lines`, the new server frame `remote_moved`), 846 amended in place (`host_code` `grew`); capability `remote_follow` (`CAPS`), no new minor and no new rule number; device-host spec change `host-follow` (rules 3, 62, 63, 65 and 76); deep-gated

A `remote_read` of a session may carry `follow`, `true` (not for a run, not with a `task`): the connection asks to be told when the session grows.
A `remote_lines` that answers it carries `follows`, `true`, only when the edge asked the computer to follow the session (`code_session_follow`) and it took the ask.
The server then sends `remote_moved { hostId, session }`, and nothing else, to each open connection of the person that read that session on that computer with `follow` in the last 120 seconds, when the computer tells (`host_code`, event `grew`, the session alone) that the session's transcript grew.
Nothing of the transcript (no line, size, cursor or state) is in `grew` or `remote_moved`: the client reads.
A connection that does not say `remote_follow` is refused a `remote_read` with `follow` (`invalid_frame`), is sent a `remote_lines` without `follows` and is never sent `remote_moved`.
