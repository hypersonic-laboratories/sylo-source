# The host never ends or refuses a session on its own

- **PR:** #3031
- **Rules:** 33's table of `rate_limited` and rules 43, 44, 56, 57 and 64 amended in place; no new rule number, op, code or wire member, no client protocol minor, no version change
- **Deep-gated:** yes (it changes when the host ends a person's program)

The host had five rules by which it ended or refused a session without the person asking: at most eight programs at once (a start or a resume that found eight ended the one idle the longest, or was `rate_limited`), the two-hour end and the 64 MiB end of a run no one steers (`code_start`), the 15-minute idle end of a run that takes words, and `--max-turns 50` on a `code_start`. A session is the person's thread; how many there are, how long one has gone on, how much it has written and whether it waits for words are no reasons to end it.

All five are gone. Any number of programs go at once, a start or a resume never ends another and is never refused for how many go, no program is ended for its age, its size, its turns or its idleness, and the host runs no timer over the runs. Rule 44 now says so, with the ends that remain: the person's (stop, Pause, unlink, sign-out of the device or of Remote), the program ending by itself, and the two that keep a program from running without the person's word (the permission helper missing or gone, rule 56 item 4; a program that cannot be recorded). `rate_limited` is no longer answered by a start or a resume. Finished runs are still kept up to a week since their last line and one hundred of them, which removes the files of a run that has ended and nothing that goes.

The host no longer reads a program's open background tasks, which only the idle end asked; what it reads from the program's lines (the settings it applied) is still read from where the last read ended, and the scan kept for each run is bounded by dropping one, not all, when there are more runs than it keeps.

**Needs a desktop release:** the rules are in the host.
