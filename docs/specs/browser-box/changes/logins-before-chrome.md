# A start whose logins are coming starts Chrome once, with them

- **PR:** #5766
- **Browser-box spec:** `hello.minor` 45 (`LOGINS_FIRST_MINOR`; 44 is another branch's)
- **Rules:** 47, 56 and 59 amended in place; `logins_load`'s budget in rule 26's table, and its `classify-logins-load` case, from 30 to 60 seconds (no new rule number, op, argument or error code, no box minor bump)

Before, every start ran Chrome on a blank profile and a load of the person's logins stopped it and started it again: two starts of Chrome where one would
do, and every tab and ref numbered again. From this change your Sylo sets `SYLO_BOX_LOGINS_COMING=1` in the environment of a start for a task when it keeps
logins for the person, and such a box starts no Chrome as it starts. The last part of the load puts the logins in place and starts Chrome once, with them.
The box starts Chrome without them for the first call that needs it, or 20 seconds after it started when no part of a load has come; a load whose Chrome
already runs (logins that come later in the start, a start with no such variable) stops and starts it again as before. While it waits, `health` starts no
Chrome and answers `"chrome": null`, `"sandbox": false`, `"logins": false` and `"tabs": 0`.

Rule 59 moves into the box from minor 45: at the last part of every load, before the cookies go in, the box reads Chrome's sandbox as rule 57 does. A Chrome started with
its sandbox that runs its renderers without it has loaded no page yet; the box stops it, takes the archive's logins out of the profile, starts it without
them and refuses the load `unsupported` with `detail` `unsandboxed`. A box in Docker, whose environment turns the sandbox off, takes them as before. Your
Sylo no longer asks `health` before a load to a box of minor 45 or later, and records a start whose load was refused `unsandboxed` as one whose logins
can't be loaded. A box below 45 doesn't check its own sandbox and ignores the variable: your Sylo asks its `health` first and loads nothing into an
unsandboxed Chrome outside Docker, as before, so your Sylo and the box's image may ship in either order.

If Chrome fails to start after the archive was unpacked, the box takes the logins out of the profile again before it answers, so a later start of
Chrome never runs them without the check.

The last part's budget is 60 seconds, as it may now hold Chrome's first start, which took up to 33 seconds on a machine new to the image.
