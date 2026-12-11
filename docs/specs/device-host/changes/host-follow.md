# A receipt window beside the line, and a session that can be followed

- **PR:** #2396
- **Rules:** 3, 62, 63, 65 and 76 amended in place, the op tables (arguments, class and results) gain a row; a new op `code_session_follow`, no new rule number or code; no client protocol minor, the wire takes the capability `remote_follow` and the gate is the op in the host's `ops`; deep-gated

**Rule 3.** The window in which a session may show a receipt for the words of `code_session_send` (rule 64) runs beside the line, as a `code_exec` program does after its commit point.
The call goes through the line up to the write of the words, and is answered when the window ends, as before; at most one window runs for a session, so the words of two sends to one session are written in order.

**Rule 63.** `code_session_follow { session }` asks the host to tell when the session's transcript grows.
It passes every check a `code_session_read` of the session passes (rule 36, rule 62's folders, a readable session, the origins a read refuses), is of class `see` with no Ask, and is answered `Following the session for 120 s.`.
A host lists it in its `ops` exactly when it follows.
The follow is the session's transcript path and its device, inode and length; at most 8 per host, the oldest dropped; each held 120 seconds from the latest call for it.

**Rule 65.** The host looks at each followed transcript's path every 100 milliseconds with `lstat` alone and, when the file is the same inode, no link, and longer or changed in time, sends `host_code` with `event` `grew` and `session`, and no other member, at most once in 100 milliseconds for each session, never held to the minute.
A different inode, a link, a vanished file or a lapsed lease ends the follow without a report.
A state change of a followed session is told at once.
`grew` is unnumbered and told for followed sessions only.

**Rule 76.** The box's code host does not list `code_session_follow`.
