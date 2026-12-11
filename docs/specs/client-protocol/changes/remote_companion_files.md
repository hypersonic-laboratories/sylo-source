# A browser opens a file of a session

- **PR:** #2749
- **Rules:** 253 and 1045 and the `remote_file` table amended in place; capability `remote_companion_files` (`CAPS`), no new minor, no new rule number, no new frame or member; deep-gated

The capability is version negotiation, not a grant: it is fixed by the connection's `hello` and `welcome`, and any browser login on a server that names it may read, as it may read a session's transcript (rule 844).
A companion (a browser's login, rule 250) may send `remote_file` (rule 1045), and only that of the frames rule 253 keeps for a full device, on a connection whose `welcome` named `remote_companion_files`. Without the capability a companion's `remote_file` is `device_required`, as it was; with it the frame is taken like a full device's and the server asks the computer `code_file_read` with the same members. `remote_send`, `remote_start`, `remote_interrupt`, `remote_models` and `remote_setup` stay a full device's, with or without it, and so does everything else rule 253 lists.
What it gives a browser is what the computer gives a full device: one part of one regular file inside the folders of a session the browser can already list and read, as the computer confines, masks and cuts it (device-host rule 116: no secret, no key, at most 4194304 bytes, 20 files opened a minute for one session). The server holds no file, and holds the open reads of one connection to four. It writes nothing, adds no host op and no grant scope. Ending the browser's login ends it, as it ends the browser's reads.
The client (`ChatSession.remote()`) sends a companion's `remote_file` only on a connection that speaks the capability; on any other it settles the request in the same step with `remote_not_sent` carrying `device_required`, so an older server or build is told at once and nothing waits on a timer.

**Superseded by `remote_any_client` (#2738).** This capability stays in `CAPS` exactly as it landed and is now a no-op: a companion's `remote_file`, like its words, start, interrupt, models and setup, is taken on a connection whose `welcome` named `remote_any_client`, and on none other. The text above is what it did until then.
