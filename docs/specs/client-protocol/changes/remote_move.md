# A running session of another Sylo program moves to the computer under its own id

- **PR:** #4121
- **Rules:** capability `remote_move` (`CAPS`), no new minor; a new device frame `remote_move`, answered with `remote_result`; the numbers it needs are claimed in the pinned issue before merge; deep-gated; device-host change `host-session-move`

A device sends `remote_move` (`requestId`, `hostId`, `session`, `mode`) for a session the computer lists `elsewhere` for another program of Sylo that takes no words (the entry has no `deliver`). It is a full device's own frame: a companion is refused it with `device_required`, a connection that did not say `remote_move` with `unknown_frame`, and no command or model call can send it.
The answer is `remote_result`, as for `remote_send` and `remote_start`; the computer's refusals keep the `code` and `detail` it gave (`not_allowed` with `not_ours`, `busy`, `ended`, `moved`, `no_manifest`), and a computer that lists no `code_session_release` or no `code_session_resume` is `unsupported` before anything is called.
- `mode` `now`: the edge calls `code_session_release` with `force` (what still runs there ends, and the computer writes the takeover manifest first), then `code_session_resume` with `takeover` (the session's first input is the takeover prompt built from that manifest, never words from the frame). The answer is `ok` with the run's id; a repeat of the request is that run.
- `mode` `when_idle`: the edge keeps the move in memory and answers `ok` with no run. When the computer lists the session idle (`waiting`: a turn or an open background task lists it `working`) the edge calls `code_session_release` with no `force` and then a plain `code_session_resume`. A host that still answers `busy` leaves it queued, any other refusal drops it, and it is dropped two hours after the request. A task finishing that starts a new turn lists the session working again, which keeps the move waiting. The queue is looked at whenever the computer's sessions are listed, so a move waits on a device that lists them; a restart of the edge forgets it.
- `mode` `cancel`: the queued move for that session, if any, is let go; the answer is `ok`.
The session keeps its id, so a device's row for it is the one row before and after, now listed as the run that resumed it.
Reach: a device that never says `remote_move` is never offered a move; the app shows "Copy to a new session" for it as before.
A hello may name one more capability (`MAX_HELLO_CAPS` still holds it).
