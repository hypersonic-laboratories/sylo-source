# A move to the computer that nobody waits on for good

- **PR:** #2326
- **Rules:** 959 and 960 amended in place (no new rule number, no wire change, no capability, no client protocol minor); with the home spec's 1.31
- **Deep-gated:** yes

A cloud Sylo moving to the computer tried a refused export again every five seconds and told nobody, while the window waited up to the move's half hour for `ready`.
An export refused for good (`quota_exceeded`, a Sylo past the plan's storage) now ends the move at once, and one refused for want of a session or the backend (`no_session`, `unavailable`) ends it once that lasted five minutes in a row: `home_move` `aborted` carries the refusal as its `code`, which the desktop app reads to stop rather than sign again and ask the person for the same end.
A window quit before the package was ready no longer holds the Sylo in the cloud still: two minutes after the connection that began the move went, with no `home_move_begin` of its statement since (a waiting window sends one every 15 seconds), the move ends as `aborted` with no `code`. After the package is ready the computer takes it in with no window needed, and the half hour stands.
A desktop app's session keeps a begin and the aborts asked before its connection opened, and sends them once it has, aborts first, so a window reopened during a take-in no longer stops at once with `old_connection`.
A cloud Sylo that made no tail keeps its copy whole, and the computer waited for the tail for good; the computer now goes on with the package it took in, tells the relay with `move_ack` `refused` `no_tail` (the home spec, rule 52), and the relay wipes the copy it kept whole as after a tail. What the cloud took after its first package is lost.
