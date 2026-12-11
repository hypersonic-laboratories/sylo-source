# A read of a session or a run runs beside the line

- **PR:** #2436
- **Rules:** 3 amended in place; no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes

A host runs one call at a time (rule 3), with two ops beside the line: `code_exec` and `code_session_send`'s receipt window. The reads of a session or a run (`code_sessions`, `code_session_read`, `code_session_follow` and `code_events`) now run beside the line too, each from the moment it arrives, whatever holds the line: they change nothing and hold nothing of the host's, so a send or a start that holds the line (a slow `code_run`, a send waiting on the program) no longer keeps a device from reading what is on its screen.
At most four reads run beside the line at once; a fifth waits in the line, as before. A read is answered, stopped and cancelled as every call is; a Pause stops it before its next commit point.
Your Sylo sends a host that says `lines` its reads in a line of their own (`read`), one at a time, beside the host's own line and the program line. A host that does not run them beside the line still takes them in order, as before.

The line a host's connection runs its calls in (`lines`, rule 3) is kept with the connection, in the socket's attachment beside its state, operations and label, so an object that wakes from hibernation still runs a read beside a slow send. Found by a live run: a woken object had forgotten it and every read waited behind the send.
