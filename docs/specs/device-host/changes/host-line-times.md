# A session page says when each line was said

- **PR:** #2730
- **Rules:** 63 amended in place (`code_session_read`); no new rule number, op or code; no client protocol minor, the wire takes the capability `remote_line_times`; deep-gated

A page of `code_session_read` that names no `task` carries one row after its numbered lines, `Times: <n>=<ms> <n>=<ms> ...`: for each line number `n` the page shows, the `timestamp` the program wrote on that line of the transcript, in milliseconds since 1970 (a whole number up to the year 2100).
A number whose line has no usable timestamp is left out, and there is no row when no line has one. The row follows the numbered lines (before `Next:`, `Earlier:`, `Model:` and the tasks), is written for a read after a cursor, from the end and before a line alike, and its numbers are the page's own: a number the page does not show is never named.
The time is the program's own record of the line, taken while the line is described, so no read goes over a transcript again; it is a number and is never content to mask. An edge that does not know the row drops it as a row of no line, and a host that does not write it leaves the edge to say no time (the client protocol's `remote_line_times`).
