# What the person has read, kept for every device

- **PR:** #4096
- **Rules:** none added; capability `remote_read` (`CAPS`), no new minor; rules 1079 and 1080 are the pattern and are not amended
- **Deep-gated:** no

A device that has read a session up to a time says so with `remote_mark` and `read`, a time in milliseconds (the computer's own time for the session, as `remote_sessions` gives it as `at`), beside the `hostId` and `key` it already names.
Your Sylo keeps the greatest `read` it was told for each session, in the same sealed set as the marks, so a smaller one changes nothing, and tells the whole set to every device with `remote_marks`, each mark now carrying `read` when it has one.
A mark that holds only `read` is a mark: it counts toward the set's bound, and the bound drops marks that hold only `read` (oldest by `at`) before any with a name, an archive or a delete. A device never reads such a mark as clearing a name, archive or delete it holds.
A device compares a session's `at` with `read` for its unread dot, so a session read on one device shows no dot on another.
A connection that does not say `remote_read` is sent no `read` (the set is lowered: marks that held only `read` are left out), and its device sends none.
The Sylo's reads of a session open nothing and send nothing to the computer. No log holds a key, a computer or a time: only counts and codes.
