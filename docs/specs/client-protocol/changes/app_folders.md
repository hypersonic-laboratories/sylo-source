# A file says whose app folder holds it, and a device keeps, clears and copies an app's files

- **PR:** #2959
- **Rules:** capability `app_folders` (`CAPS`), no new minor and no new rule number; the apps spec's rules 17 and 18 gain the Remove sheet, Clear and the read-only folder
- **Deep-gated:** no

A Hub app's own files are rows of the person's Files under the work key `app:<id>`. Until now the Drive listed them as plain output files and a delete of one removed it, which would have
let a single delete happen around Clear. With the capability `app_folders`:

- `FileRef` gains three optional members, set from the row: `app` (the app whose usage line counts the file, so the files listed under an app match its line), `appFolder: true` (the file
  is in the app's own folder, which Clear and Remove delete) and `fromApp` (the app a file the person saved came from). A connection that did not say the capability is sent a `file` and a
  `files_page` without all three.
- Three frames a device may send, each answered by one `files_result`: `app_files_keep {opId, app}` (Save its files to Drive: the app's rows become the person's, where they are, with no bytes
  copied, and the app's line moves to Files), `app_clear {opId, app}` (Clear this app's data: its saved items and its files, by the one wipe the removal uses; the app stays listed) and
  `file_copy {opId, id}` (Save a copy to Drive: one file of an app's folder is copied to a new file of the person's, marked `fromApp`). A connection that did not say the capability is
  refused each as `unknown_frame`. A host never sends them.
- The file code `full` joins `no_keys`, `busy`, `unavailable` and `not_found`: `file_copy` answers it when the Drive has no room. Only the answer to a cap-gated frame carries it.
- `file_delete` of a file in an app's folder is answered `not_found` for every client, and the file stays: an app's folder is read only from the person's side, and only Clear and Remove
  delete it. A withdrawal by the Hub never keeps an app's files, and `app_files_keep` for an app the person's apps do not list, one they removed or one the Hub withdrew is `not_found`.
