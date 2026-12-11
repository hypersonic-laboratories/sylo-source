# The Files, Library and attachment reads are not paced, and a file may be 100 MiB

- **PR:** #3105
- **Rules:** 438, 551, 776 and 1006 amended in place; no new rule number, frame, member, capability or client protocol minor

A connection may send any number of `files_list`, `file_get`, `usage_get`, `artifacts_list`, `artifact_get` and `library_thumbs_get`: the 30 a minute of rules 776 and 438 and the 120 thumbnails a minute of rule 1006 are gone, and the server answers none of them `busy` for a count. `busy` stays in the codes, for a read that cannot be served now. A device no longer pauses for a minute after a `busy`, and opens up to 6 fetches of file bytes at once, where it opened 2. `library_thumb_put` keeps rule 1004's count of 60 a minute.
An attachment may be up to 104857600 bytes (100 MiB) a file, where it was 10 MiB (rule 551), and the uploads being brought in may hold that many bytes in all, where they held 24 MiB; the 8 an attachment count, the 250 MiB kept for a person and the quota checks stand. A server below this change refuses a larger `attach_put` as it always did, so a device built from this change shows its own error for a file the server will not take.
