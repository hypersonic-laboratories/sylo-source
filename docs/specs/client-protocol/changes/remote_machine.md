# A computer says Remote is off there, and a session needs macOS folder access

- **PR:** #2235
- **Rules:** 844 and 1051 (amended in place; no new rule number, no client protocol minor)

Capability `remote_machine`. Remote is one switch on each computer, the person's own yes on that computer (the device-host spec); nothing on this wire turns it on, and no client frame, server frame or member carries or changes it. What the wire adds is how a computer's answer says it.

`remote_folder_list` may carry `off`, the boolean `true`, when the computer answered that Remote is off there; `folders` is then `[]`. A client that reads `off` says once that Remote is off on that computer and that the person turns it on there, and asks that computer for nothing else until its list says otherwise. A connection that did not say `remote_machine` in its `hello` is sent the list without `off`, an empty list as it always was.

A session of the person's in a place macOS guards (Desktop, Documents, Downloads, iCloud Drive) without Full Disk Access for Sylo on that computer is listed in `remote_sessions` with `readable` `false` and a new optional member `access`, one of `desktop`, `documents`, `downloads` or `icloud`; `access` is allowed only with `readable` `false`. A read, a send, a run or a carry-on in it is refused `folder_access` (a `remote_result` with `outcome` `refused`, `code` `folder_access`, `detail` the same place word); the computer never raises a macOS prompt for it. A client that reads either says which place needs Full Disk Access for Sylo on that computer. A connection that did not say `remote_machine` is sent the session without `access` (still `readable` `false`) and the refusal as `not_found` without its detail.

The edge reads the computer's words and holds none of this: `Folders: off` for `off`, and `, needs folder access <place>` in the place `, not readable` takes on a `code_sessions` line for `access`.
