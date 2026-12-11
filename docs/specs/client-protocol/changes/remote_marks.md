# A session's name, archive and delete kept for every device

- **PR:** #2450
- **Rules:** 1079 and 1080 added; capability `remote_marks` (`CAPS`), no new minor; rules 89 to 93 are the pattern and are not amended
- **Deep-gated:** yes

A device sets a name for a session of Remote, archives it or deletes it with `remote_mark`, naming the computer (`hostId`) and the session by the key Remote uses, a run's id or a session's UUID.
Your Sylo keeps the set sealed, in the person's own object only, and tells it whole to every device of the person that speaks `remote_marks`, with `remote_marks`: after the sync of a connection that speaks it, and again to all of them after any change.
A connection that does not say `remote_marks` is sent no `remote_marks` and is refused a `remote_mark` as a type it does not define (`unknown_frame`).
The set is at most 1000 marks, the newest by `at` kept, and a deleted session's mark is the last to go.
The person's Sylo leaves a deleted session out of the sessions it shows the person in chat (`remote list`), and shows the name the person gave in place of the computer's.
No log holds a name, a key or a computer: only counts and codes.
