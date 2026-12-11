# The person's own folders, to any depth

- **PR:** #3158
- **Rules:** capability `drive_folders` (`CAPS`), no new minor and no new rule number; amends rules 767 to 780 in place
- **Deep-gated:** no

A folder is a node of the person's sealed Drive. With the capability `drive_folders`:

- A record of the kind `folder`, scope `files`, sealed like a file's (backend API spec, rule 32): id `d` and 21 base64url characters drawn by the server; plaintext `{v: 1, name, parent, at, changed}`.
  The root is not a record. A file's record is version 2: `folder` (a folder id) in place of `path`, `changed`, and the details `device`, `w`, `h`, `taken`, `pages`. A version 1 record is read as before;
  on the first `files` key after the deploy the server makes a folder record for every segment of every `path` and rewrites the records to version 2 in batches, resolving a path through the
  new folders until its record is rewritten. Nothing about the tree is in plaintext: names, parents and details are inside the seal.
- `FileRef` carries `folder`, `changed`, `device`, `w`, `h`, `taken` and `pages`, and `path` stays the folder's path from the tree (left out past 255 code points). Server frames `folder {id, name,
  parent?, at, changed, count}` and `folder_gone {id}` go to every connection that speaks the capability and may read the Files. `files_list` gains `folder` (a folder id, or `"root"`): that folder's
  direct files, newest first, paged as rule 775. The first page of a list carries `folders`: the folder nodes `{id, name, parent?}` that fit a frame; the rest follow as `folder` frames.
- Device frames, each answered by one `files_result`: `folder_make {opId, name, parent?}` (done with the new `id` and `name`, or the existing folder of that name), `items_move {opId, items, to?}`
  (1 to 500 files and folders, all or nothing), `item_rename {opId, id, name}` and `items_delete {opId, items}` (a folder goes with everything under it; a browser's companion may not delete,
  as rule 779 has it). Move and rename rewrite one record each; a folder's children point at its id and move with it. Delete marks the whole subtree gone in one transaction and removes it
  bottom up in batches that a restart resumes.
- Rules the server enforces: no cycle (a folder can't move into itself or under itself: `invalid`); a name is unique in its folder after NFC and case folding, and a clash gets " (2)", " (3)" before the
  extension (the result says the name used); at most 64 levels and 10000 items directly in a folder (`limit_reached`); an app's own files can't be moved, renamed or deleted from the person's side
  (`invalid`, change `app_folders`).
- `files_result` gains `id` and `name` (on done) and the codes `invalid` and `limit_reached`. A connection that did not say the capability is refused the new frames as `unknown_frame`, a `files_list` with
  `folder` as `invalid_frame`, and is sent none of the new members, `folder` frames or `folders`.
- `prefs_set` and `prefs` (rule 1000) gain `driveView`, `"grid"` or `"list"`: the Drive's view, kept with the preferences and the same on every device. A connection that did not say the capability is refused a `prefs_set` that carries it (`invalid_frame`) and is sent a `prefs` without it.
- Served on staging and locally only: production does not say the capability in `welcome.caps`.

## Uploads

Until now a device could list, fetch and delete Drive files but not add one: a file reached the Drive from a task, a document copy or a chat attachment kept by rule 1010 (which turns a
picture into a still WebP). With the capability `drive_folders` (uploads are part of it, folded in from a separate capability so a hello stays within its 64 names):

- A device sends `file_put {opId, part, parts, data}` in parts of at most 65536 bytes (`data` is base64url), the shape of `attach_put` (rules 546 to 552). Part 1 also carries `total` (bytes),
  `sha256` (base64url of the whole), `name` (cleaned by rule 768's rules on the server), and optionally `folder` (a folder id), `kind` (`photo` or `file`, a hint
  only) and what the device read of the file before sending: `w`, `h` (pixels), `taken` (the photo's own date, in milliseconds) and `pages`. Later parts carry only `data`. The parts of one
  upload are sent in order.
- The server answers once with `files_result`: `done` with the file's `id` and the `name` it was given (a name already in the folder gets " (2)" before its extension), or `refused` with
  `no_keys` (no `files` key came in time; the device retries when keys come), `full` (asked once before part 1 is taken), `busy` (more than 3 uploads open on the connection),
  `invalid`, `not_found` (the folder), `limit_reached` (the folder holds 10000 items) or `unavailable`.
- The bytes are kept as sent: no conversion. `media` is found from the bytes (rule 553), never from the device's claim, and `source` is `{kind: "device"}`. Text-like files of one piece or less
  get their words read by the same free reader attachments use.
- The server cuts the stream into the Drive's 1 MiB pieces and seals and stores each as it completes, then writes the record last (rule 772), holding at most one piece and one part. It checks the
  running SHA-256 at the end and refuses `unavailable` (deleting the pieces) if it differs. An upload with no part for 120 seconds is let go and its pieces deleted.
- `w`, `h`, `taken` and `pages` are kept in the sealed record only when within bounds (1 to 65535 pixels; a time after 1990 and before now plus a day; 1 to 100000 pages) and only for a
  picture or a video (a PDF's pages come from the reader). A connection that did not say the capability is refused `file_put` as `unknown_frame`.
- A file is at most the Drive's per-file maximum in force (rule 769); a larger one waits for streamed manifests.
- Served on staging and locally only: production does not say the capability in `welcome.caps`.
