# A Drive file up to 5 GiB, uploaded and read by piece

- **PR:** #5226
- **Rules:** capability `drive_big_files` (`CAPS`), no new minor and no new rule number; amends rule 769 and the change `drive_folders` in place
- **Deep-gated:** yes (sealing paths, and rule 769's integrity duty)

A Drive file is capped at 10 MiB (rule 769) because the object that serves it (128 MB) once opened a whole file to read or save it. Only the object's own whole reads need that bound; a device's
upload and download pass through the object one 1 MiB piece at a time. With the capability `drive_big_files` two numbers replace the one:

- **`MAX_FILE_BYTES` (10485760) stays what the object opens whole**: a command's or an app's read, a copy, a task's or the model's save, a kept download, a made picture, a Locked upload (sealed whole
  on the device) and a whole `file_get`. A read that would need a bigger file together is refused: a command or an app is told it is too big to read there (`limit_reached`), a whole `file_get` is
  answered `unavailable`. One place decides it, the object's open of a record, before any blob is fetched.
- **`MAX_DRIVE_FILE_BYTES` (5368709120, 5 GiB) is what a device may upload and download.** A record names at most 5120 pieces (`MAX_DRIVE_PIECES`), about 135 KB sealed; a larger file would need an
  index blob and is a later change. The real limit is the person's storage, asked once before part 1 and enforced by the backend on every blob.

## Upload

- `file_put` part 1 may name `total` up to 5 GiB and `parts` up to 81920. The whole's `sha256` is on part 1, or, so the file is read once, on the last part when part 1 has none; a second one is
  `invalid`. The running digest the object keeps decides, never the device's word.
- After each piece is sealed and stored the object sends `file_put_ack {opId, stored}` to that connection (`stored`: the bytes kept so far). A device keeps at most 4 MiB (`UPLOAD_CREDIT_BYTES`) sent
  beyond the last `stored`.
- The window is enforced before the queue: for a connection that speaks the capability each `file_put` is counted when it arrives, ahead of the order it is queued in, as bytes admitted and not yet
  stored. Past 8 MiB (`UPLOAD_ADMIT_BYTES`) that upload is answered once `files_result {refused, busy}`, its stored pieces are deleted, and its later frames are dropped without being queued. The window is
  per upload; an upload of a connection that did not say the capability is not counted, and its file is at most 10 MiB.
- A connection that did not say the capability is refused a `file_put` that names a `total` past `MAX_FILE_BYTES`, `parts` past 160 or a `sha256` on a later part (`invalid_frame`). A locked upload is
  `invalid` past 10 MiB.

## Read

- `file_get` gains `pieces {from, count}`: `count` is 1 to 4, `from + count` is clamped to the record's pieces, and a `from` past the last piece is `unavailable`. The answer is the `file_body` parts of
  those pieces alone, numbered from 1 over them (`parts` is their count), each piece opened under its own blob id and its length checked against the record. The object holds one piece at a time. A
  locked item cannot be read by piece.
- Rule 769's reader duty splits. A piece is trusted by its envelope's authentication under its own blob id and its place in the sealed record (the object's duty). The whole file's length and SHA-256
  against the list's `sha256` are checked by the device, incrementally as the pieces arrive, before the file is handed to a viewer, a save or a share.

## Older connections, deleting

- A `file` or `files_page` that carries a file past 10 MiB is not sent to a connection that did not say the capability, whose schema would refuse it. The file still counts in `usage`. `file_put_ack` is
  an unknown frame to it.
- Deleting a file, emptying its Trash and the cleanup of a failed upload delete its blobs in batches of at most 500 per event; the rest are noted as orphaned and the object's alarm continues.

## Serving

Served on staging and locally only: production does not say the capability in `welcome.caps`.
