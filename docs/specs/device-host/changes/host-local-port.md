# The desktop window reaches its own host over Tauri IPC

- **PR:** #pending
- **Rules:** none claimed, no capability name, no frame or value change. The frames the window and the host speak are the data plane's own (`data_open` of kinds `session`, `page`, `blob` and `list`, `data_credit`, `data_close`, and what the host sends back); only the carrier is new.

The desktop app's window and its host are one process. The window may read and write its own computer's Code sessions without a round trip through the edge:

- **A second plane on a second port.** The host makes a second data plane whose port is one Tauri IPC channel the window gives. It serves with the link plane's own gate, registry and keys, so what it admits is what the link plane admits (Remote on, not paused, the same scope). It keeps its cursors in memory only: nothing new is written to disk, the edge keeper is untouched, and the plane's channel numbers are its own.
- **Four commands, one capability.** `code_local_attach`, `code_local_data`, `code_local_send` and `code_local_start`, granted by `capabilities/code-local.json` to the window `main` at the app's own address alone, with no remote URLs.
  - `code_local_attach` takes the window's session token and returns the host's id only when the token is the linked account's own (`link.check`, the check `hands_token` makes), and only while the host is linked, Remote is on and the person has not paused it. Every other command repeats that the host stands and names the id attach returned.
  - `code_local_data` takes only `data_open` of the four kinds, `data_credit` and `data_close`, read by the decoder the link uses. Any other frame is refused and nothing is run.
  - `code_local_send` is the person's typed words for a session by its id: `code_session_type` with `person` and origin `turn`, under the key the edge makes of the request (the digest of `remote-send:<request id>`), so the host's one record of keys writes the words once whichever path asked. It takes no files, mode or model; those go through the edge. `code_local_start` is `code_run` for a session the device named, in the mode that asks. These two are the one place on this computer that sets origin `turn`; no other op is reachable through the window's path.
  - A call's answer goes back to the window and never on the edge's connection.
- **One path per stream, mended from the cursor.** The app chooses the path at each open and never moves a stream under itself. A refused attach or a failed call re-opens what the window held on the edge from each stream's cursor, as after a link drop, and the next open tries IPC again. A send that the window's path did not answer is asked again through the edge under the same key.
- **Timing.** The host logs `hands.data.receipt kind=read path=link|local lag_ms` for each receipt it raises to `read`: the file event to the port, content-free.

Every other device still reads through the edge, from the link plane, and sees the same receipts.
