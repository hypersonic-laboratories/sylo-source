# A folder a session's own words name opens on the person's device, with what is inside it

- **PR:** this change
- **Rules:** 116 amended in place (a new item 1b beside 1a); 123 and 62 read as before otherwise; no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes

Item 1a of rule 116 lets `code_file_read` hand out a file whose exact path a session's own transcript names. A link to a folder (an evidence folder beside the
session's folders) still answered `outside_folders`, as did every file inside it. Item 1b: a folder whose whole path the session's own transcript names (with or
without a trailing slash), or any folder or file inside it, is listed by `code_folder_list` and read by `code_file_read`. The folder named must be a folder the
settings put within reach of a read as a session's own (Remote on, not a broad folder, not protected, not in a folder set apart), a real folder and no link; what lies
inside is judged by its real path against it, so a link out of it leads nowhere. Everything else of the judgement holds unchanged: hidden folders, `Library`, `.ssh`,
`.env`, key material, secret stores and the host's own stores are refused however named, nothing is written, and only the person's own device (origin `turn`) is given
it. The home folder itself is named by no path (it is broad).

`reaches_sessions` now reaches the home folder itself for a look (class `See`) so a session the person runs in the home folder is listed and read in Remote rather than
shown as "Not shared"; nothing is started or changed there.

A registry record whose process is gone and that never wrote a transcript is no session and is no longer listed: a program started and stopped without a turn left one
under a new id each time, which listed as new each time and could not be archived for good.

A session's last-active time (`at`) is the time of the newest user or assistant line of its transcript (the last 4 MiB are looked through, answered from a keep while the
file is as it was), and the file's last write only when no such line is found: the program appends lines that are no message (a queue operation, a pull request link, a
mode, a cost) long after the last reply, which moved `at` with no new message.
