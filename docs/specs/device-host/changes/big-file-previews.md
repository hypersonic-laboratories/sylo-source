# A file a link names opens up to 64 MiB on the data plane

- **PR:** this one
- **Rules:** 116 (item 1, the size) amended in place for one path; no new rule number, op, frame or code. No device or edge change is needed to carry it: `remote_blob` with a `path:` ref and `data_ok.bytes` already allow a blob of up to 256 MiB.

`code_file_read` (the tool plane, parts of 14250 bytes, at most 295) keeps its 4 MiB. The data plane's `remote_blob` of a `path:` ref (a link a reply names; parts of 900 KiB) now hands out a file of up to 64 MiB, the size a file handed out to be sent already may be (rule 98), and a text file the same way as a picture or a PDF (`text/plain`, which the wire already names).

- The judgement is the one of `code_file_read`, whole and unchanged: the session's folders (or the one file its transcript names), secret stores and key material by name, a place macOS guards, the open file's own real path and identity, what the bytes are (text masked as the host does, a picture or PDF drawn from a stripped copy, anything else `not_previewable`). Only the size it compares against differs (`judge_in_whole`, `judge_named_whole`).
- A file over 64 MiB is `too_large`; over 4 MiB on a host without this change, `too_large` as before.
- The host holds one whole-file read at a time (a read keeps the file and its copy in memory while it is judged and cut): another ask while one is under way is refused `busy`.
- An older host answers a text file by `unavailable` and a file past 4 MiB by `too_large`, as it always did; the app then asks the tool plane in parts.
