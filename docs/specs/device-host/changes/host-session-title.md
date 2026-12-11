# A session's name is written into its own transcript

- **PR:** (this change)
- **Rules:** one op appended last, `code_session_title`. No new rule number is claimed beyond rule 124, which holds the session's name; claims in #498 are the lane's to copy into its Plane item.

A rename in Code kept the name only in the shared record (`code_session_name`), so a program that reads a session's name from its transcript (the program itself on resume, Sylo RS) never saw it. This op gives the session the name the way the program's own `/rename` does.

- **`code_session_title`** (`session`, `folder`, `name`; a change in the session's folder, as `code_session_name` is). It appends one line to the session's transcript, `{"type":"custom-title","customTitle":<name>,"sessionId":<session>}` and a newline, in that member order, with the name's white space folded to single spaces. When the transcript's last line has no newline yet (the program is still writing it) a newline goes first. It is one `write` to a file opened for appending (never a rewrite, never through a link, only the person's own file with one name) followed by an `fsync`. When the newest `custom-title` in the last 256 KiB already is the name nothing is written and the answer is `done`. A session whose transcript is not found is `not_found`. The call is held as `code_session_name` is: only a turn of the person's own that has read nothing from outside.
- **Reach:** a host lists the op exactly when it does this; your Sylo then sends it with every device name it also sends as `code_session_name`, and only the name to a host that lists one of them. A host that lists neither keeps the name as a mark of your Sylo alone.
- **Reading:** the order of rule 124 is unchanged; the transcript's `custom-title` is read as before, so after a rename the record and the transcript agree.

Vectors: `check_args`, `classify`, `summarize` for `code_session_title`.
