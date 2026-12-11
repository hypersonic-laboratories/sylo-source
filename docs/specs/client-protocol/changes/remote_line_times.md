# A read says when each line was said

- **PR:** #2730
- **Rules:** 844 amended in place (the `remote_lines` `times`); capability `remote_line_times` (`CAPS`), no new minor and no new rule number; device-host spec change `host-line-times` (rule 63); deep-gated

A `remote_lines` may carry `times`: an array with one whole number for each of `lines`, in milliseconds since 1970 (up to the year 2100), the time the transcript's own record of that line gives; `0` for a line whose record says none.
It is absent when the computer gave none (an older Sylo on it), and the frame is refused whose `times` is not as long as its `lines`.
A connection that does not say `remote_line_times` in its `hello` is sent the frame without `times`, the rest as it was, and reads those lines with no time, as it did.
The edge gives it whenever the host gives it (the host's `Times:` row, `host-line-times`), for a read after a cursor and for a read from the end or above a line alike, so a session opened at its end carries the time of every line it shows.

A device draws the time between messages from it, with the chat's own rule (a time over a conversation's first message and over one that comes 15 minutes or more after the one before it): a line read from a transcript is stamped when it was said, not when it was read.
A line that arrives while the session is open is still its arrival time on the device, so it settles into the thread as it did.
