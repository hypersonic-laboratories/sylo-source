# The data plane reads the sessions of the host's own runs, and a listed one names its run

- **Rules:** 120 amended in place (no new rule number, no wire change: `run` is already an optional member of a list row).
- **Deep-gated:** yes (the Mac's read gate): it reads no session the gate did not already allow by folder, setting and place; only a session its own runs printed is no longer left out.

Rule 120 sent a `data_open` for a session of this host's own runs the same way the tool plane's read does: `not_found`, and the list left such a session out. The tool plane reads
a run by its run id, so for it the exclusion kept one conversation from standing twice. The data plane has no run id: a session Remote starts is a run, so its thread could
neither be opened nor found.

**What changes.** The data plane's gate (every channel kind: stream, page, blob, list) no longer excludes a session a run of the host printed, nor the process of that run. Every
other check of rule 120 is unchanged (Remote on, folder within reach and set to see Allow, nothing macOS guards without Full Disk Access). A list row of such a session carries
`run`, the run's id, so a device that started the run, and knows it only by that id, finds the session to open. A session no run printed carries no `run`.

**Needs a desktop release to reach a Mac.**
