# The data plane: a session's blocks, pages, pictures and list pushed on channels

- **PR:** #3100
- **Rules:** 1084 to 1086 added; 1 and 7 (a binary message), 843, 844, 846, 847, 848, 1045 and 1083 amended in place; capability `data_plane` (`CAPS`), no new minor; device-host change `host-data-plane` (rules 120 and 121); not deep-gated

Remote read a session through the tool call: a `remote_read` the server turned into `code_session_read`, 60 lines and 12000 characters a call, one call at a time, parsed back from prose, with a picture in parts of 14250 bytes. This change adds a second plane to the sockets that exist. It is not an op: it passes neither `host_call` nor `host_result`.

**The capability.** A connection that says `data_plane` in its `hello` and is named it in `welcome` may send `data_open`, `data_credit` and `data_close`, and is sent `data_ok`, `data_refused`, `data_blocks`, `data_sessions` and `data_end` and binary parts. Without it, each frame is a type the connection does not define (`unknown_frame` from it; the server lowers its own frames away, `CAP_LOWERINGS`), and a binary message is `malformed` as ever. A host says it too and lists what it serves in `host_hello.data`. The capability carries the plane's own frame sizes (a `data_blocks` and a `data_sessions` frame up to 960 KiB), so it does not wait on a general large-frame capability.

**Channels (rule 1084).** A client opens a channel with `data_open {chan, kind, hostId, ...}`, `kind` one of `remote_session` (a session or a task: the newest `tail` blocks, or the blocks since `have`, then every new one pushed), `remote_page` (blocks `before`, `after` or `around` a block id, up to 600), `remote_blob` (a picture or file by `ref`, as binary parts) and `remote_list` (the computer's sessions as upserts and removes). A channel has a byte credit the client grants and tops up with `data_credit`, so the server never sends faster than a device draws. Admission is `remote_read`'s, one function; the server maps each client channel to a channel it opens on the host, and one host channel serves every device watching the same session.

**Answers (rule 1085).** `data_ok` (the position a stream pushes from, or a blob's size and type), `data_refused {code}`, `data_blocks`, `data_sessions` and `data_end`; a blob's bytes are raw WebSocket binary messages, a 12-byte header (`u8` version 1, `u8` flags with bit 0 on the last part, `u16` zero, `u32` `chan`, `u32` `part`) and at most 900 KiB. `data_blocks` and `data_sessions` may reach 960 KiB.

**Blocks (rule 1086).** The block is the unit: stable `id`, `order`, `ts`, `role`, `kind`, and the members of its kind, with Sylo's `by` and `key`. A device merges by `id`; `reset` replaces. A picture is inline up to 512 KiB or a `ref`; its `mediaType` and `dataUrl` are from an allowlist (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/heic`, `application/pdf`), so `data:text/html` never reaches a view.

**Unchanged.** `remote_send` and the control frames (stop, start, mark, models, setup, folders) are the tool plane's and are as they were; `remote_read`, `remote_lines`, `remote_moved`, `remote_file` and `remote_picture` stay for a connection that does not say `data_plane`. The shared schemas and the binary header are in `packages/protocol/src/data-plane.ts`.

**Reserved.** The host link reserves the kinds `file`, `picture` and `box` for later work and refuses them `unsupported`; a later client kind is a capability of its own.
