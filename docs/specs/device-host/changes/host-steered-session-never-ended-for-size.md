# A session that takes words is never ended for how much it has spooled

- **PR:** #3022
- **Rules:** 44 amended in place (the limit on what one program may write); no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes (it changes when the host ends a person's program)

The change `host-spool-limit-spares-workers` raised the end for a program with a background task open to 512 MiB. A coordinator and its sub-agents write into one spool, so one that works for long enough still passed it, and the host ended the whole of it, workers included. A session is the person's thread; how large it has grown is no reason to end it.

The host now ends a program for what it spooled only when no one steers it (`code_start`): 64 MiB, as before, and the two-hour end of such a run is unchanged. A run that takes words (`code_run`) is not ended for spool size at all, with or without a task open, and the 512 MiB limit is gone. Pause, a stop, an unlink and the idle end (which already waits for an open task and loses nothing) are unchanged. The host adds no end for free disk.

So that a spool of many gigabytes costs the host nothing, the questions it asks of the program's lines (does it have a background task open, what mode and model has it applied) are read once and then only from where the last read ended, a line too long to hold being skipped whole, rather than from the program's first line on every question.

**Needs a desktop release:** the limit is in the host.
