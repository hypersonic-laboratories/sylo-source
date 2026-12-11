# A Hub tool app keeps its own files (`files`)

- **PR:** #2511
- **Rules:** 15, 17, 18, 19 and 21

Rule 15 adds an eighth use, `files`, to the uses a manifest may list (`uses` is 0 to 7), and a flag of a tool may say `file: true` where the app lists `files`: the flag's
value is the id of a file the calling work can read. Rule 18 adds the app's own files: `files.put(bytes, {name, type})`, `read(id)`, `list()`, `remove(id)` and
`given()`, bound to the app by the person's Sylo; a file is at most 10485760 bytes; an app keeps at most 1000 files and 1073741824 bytes, counted in the person's Drive
as the app's; a tool call puts at most 8 and reads at most 33554432 bytes; an app puts at most 200 a UTC day; `read` takes only the app's own files and those the call was
handed, and answers `not_found` for any other id, by one lookup, as for an id nothing has; a flag that says `file: true` carries a file the calling work can read, or the
call is refused before the app runs; puts of a call that does not answer, or whose app no longer stands, are deleted; the media type is found from the bytes, and what a
browser would run or draw is kept as a download. Refusals are `SyloError` with `too_large`, `drive_full`, `rate_limited`, `not_found` or `unavailable`. Rule 17 says the
sandbox's only storage is these host calls. Rule 19 says `files` is not a write. Rule 21 says removing the app, and a withdrawal, delete its files. The files are rows of
the person's Files under a work key of the app's, sealed under `files`; the person's own work never lists or opens them. No wire changes: the Drive's usage already carries
`files` for each app (client protocol, rule 780). A reader that does not know `files` leaves it out of a grant, so the app is held (rule 21).
