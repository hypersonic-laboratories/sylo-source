# A folder of a coding folder, listed for the person's device

- **PR:** #3682
- **Rules:** 123 added; the argument, class and result tables gain `code_folder_list`; one new op, appended last in the table; no new code; no host minor; deep-gated

A link to a folder in a Remote thread opened nothing: `code_file_read` answers a folder `not_found` with the detail `not_a_file`, and the host had no op that lists a coding folder. `code_folder_list` (rule 123) takes exactly one of `run` and `session`, a `path` and a `limit` of 1 to 200, and gives the entries of one folder inside the folders the run or session works in, folders first, each with its kind, and for a file or a folder its size or time where it has one.

**One boundary.** The folder is judged on its real path, every link followed, against the folders the host recorded for the run or session and never the call's: outside them is `outside_folders` whether or not it exists, a hidden or protected place, `Library` or a secret store is `secret_store`, a place macOS guards is `full_disk_access`, and a file where a folder should be is `not_found` with the detail `not_a_folder`. Rule 116's exception for a file a transcript names does not apply. The entries are what `files_list` lists, less any name that is key material, a secret store or one the result mask would change; a link is named and never followed.

**Not paced.** The spec of this change asked for 30 listings a minute for a session. Change `host-unpaced` took every pacing off the host but the hourly counts that are safety gates (sends, moves to the Trash), and a listing reads a folder and changes nothing, so it is not paced either: the folder's own entry cap, the 20000 characters and the 20 second budget bound a call.

**Needs a desktop release to reach a Mac.** A host that does not list the op leaves a device with the old behaviour for a folder, a words-only "Update Sylo on your Mac".
