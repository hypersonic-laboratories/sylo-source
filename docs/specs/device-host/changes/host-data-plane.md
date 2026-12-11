# The data plane: a session's blocks, pages, pictures and list pushed on channels beside the tool plane

- **PR:** #3100
- **Rules:** 120 and 121 added; 45, 63, 65, 97, 116 and 119 amended in place; no new op, argument or code; the op table is unchanged and a test keeps it free of any data-plane name; the host's advertisement is `host_hello.data`, and the gate is the capability `data_plane` of the client protocol (rules 1084 to 1086, change `data_plane`); not deep-gated

A host that has `data` in its `host_hello` serves **channels** (rule 120): `session` (one session or one of its tasks as blocks, a backfill and then every new block pushed when its file changes), `page` (blocks around a block id, `limit` up to 600), `blob` (one picture or file by a block's `ref`, as binary parts) and `list` (the session list as upserts and removes). The kinds `file`, `picture` and `box` are reserved for later work and refused `unsupported`.

**Why a plane of its own.** The tool call (`host_call`, answered by `host_result` with a text of at most 20000 characters) is the model's way to ask a computer for something. Reading a session through it meant 60 lines and 12000 characters a call, one call at a time, a pull every few seconds, a result parsed back from prose, and a picture in parts of 14250 bytes each a round trip. A channel has none of these: it is not an op, so it passes neither the op table, `host_call`, the host's queue, the op ledger, the call counts nor the recorder; its content is structured JSON and raw binary, never model text; any number run in parallel; and the host pushes.

**What does not change.** `code_events`, `code_sessions`, `code_session_read`, `code_session_picture`, `code_file_read` and `files_read_bytes` are as they were, for the model, for a run's output and for a host that does not advertise `data`. A host without `data` is opened no channel, and a device keeps the old path.

**Admission.** A channel of a session runs the host's own read check for it once at `data_open` (rules 36 and 62), called directly: the same folder scope, Remote's setting and hidden places as a read through the table. A channel names a session, a task and a `ref`, a block's or `path:` and an absolute path that rule 116's judge decides at the open.

**Flow and limits.** A channel has a byte credit the server grants at open and tops up; the host waits at zero. At most 64 session and list channels and 16 page and blob channels are open; a channel past them is `busy`, never a close.

**A drop is invisible.** The host keeps its session channels with their cursors across a link drop and announces them in `host_hello.streams`; the lease of 90 seconds counts from the last renew or reconnect; while a channel is open the host sends `ping` every 30 seconds. After a reconnect the host pushes from its cursor and never sends the backfill again.

**Frames.** A `data_blocks` or `data_sessions` frame may reach 960 KiB (the host cuts at 900 KiB) on a link whose host advertised `data`; a binary part is a 12-byte header and at most 900 KiB (rule 121). The vectors of this spec are unchanged: the plane adds no op.
