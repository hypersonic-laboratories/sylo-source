# Any file on the computer opens on the person's own device

- **PR:** this change
- **Rules:** 116 amended in place (a new item 1c beside 1a and 1b; item 1a's naming is no longer a condition); no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes

`code_file_read` handed out a file outside the folders a session or run works in only when the session's own words named its whole path (item 1a), so a link to a
file the words did not name (a picture in a notes folder, a file the person was told of in other words) answered `outside_folders`. Item 1c: for the person's own
device (origin `turn`), a file at any whole, canonical, absolute path is handed out wherever it is, as a file of the folders is, for the person's own tap of a
preview. A link at the last segment is followed and the file is judged by where it really is.

What does not change, and is now the whole boundary for such a file: only origin `turn` is given it (a `task` is `outside_folders`, `routine` and `outside` are
`not_allowed`); the session or run must still be one of the person's own within reach (`not_found` otherwise, Remote off included); a folder the person set to Deny
for looking around the file's real path stays closed (`outside_folders`); the credential rules refuse it however it is named (`.ssh`, `.gnupg`, `.aws`, `.kube`,
`.config/gcloud`, `Library` and its Keychains and browser profiles, `.docker/config.json`, every hidden segment, any `.env` or `*.env`, key material by name, the host's
own stores, and every place outside the home folder and `/Volumes`) as `secret_store`; a place macOS guards without Full Disk Access is `full_disk_access`; the open
file's identity and place, `too_large`, the mask and `not_previewable` all hold; nothing is written, and a folder is never listed. `code_folder_list` and
`code_file_find` are unchanged: a folder outside the folders is still listed only under item 1b. A host without this change answers such a file `outside_folders`,
as before, so a device needs no negotiation. The data plane's `path:` read of a block (rule 120) is judged the same way.

Follow-up (same change): a path written `~/` is made whole from the home folder before it is judged, as the app writes a path under it, and a path outside the session's folders that leads to nothing is `not_found` (it was `outside_folders` when nothing outside could be asked for).
