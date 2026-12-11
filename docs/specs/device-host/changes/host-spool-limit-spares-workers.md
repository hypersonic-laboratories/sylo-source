# A program with a background task open is not ended for what it spooled

- **PR:** #2979
- **Rules:** 44 amended in place (the limit on what one program may write); no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes (it changes when the host ends a person's program)

A coordinator run keeps its sub-agents' lines in the same spool as its own, so one that fans work out passes the 64 MiB limit in hours. The host ended it for that every half minute whatever it was doing, which took its background sub-agents, shells and monitors with it; the next words resumed the session, and the program wrote a notice that those tasks "didn't finish before the previous session ended". The idle end already waited for open tasks; this was the one end of a steered program that did not.

The limit is now 512 MiB for a steered program that has a background task open (the program's own `task_started`, `task_notification` and `background_tasks_changed` lines, read as for the idle end), and stays 64 MiB for one that has none. The larger one is the disk's and applies whatever the program is doing. The two-hour end of a run no one steers, the idle end, the end for room, Pause and an unlink are unchanged.

**Needs a desktop release:** the limit is in the host.
