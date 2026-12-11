# A session page names the model of its last answer

- **PR:** #2441
- **Rules:** 63 amended in place (`code_session_read`); no new rule number, op or code; no client protocol minor, the wire takes the capability `remote_model`; deep-gated

A page of `code_session_read` that names no `task` carries one row, `Model: <model>`, after its other lines and before the `Tasks:` rows: the model of the session's own last assistant answer.
It is read from the program's records (the `message.model` of the last assistant line of the session's own transcript; a sub-agent's lines and the program's `<synthetic>` are none), 1 to 64 plain characters.
It is held in the same per-transcript sums as the tasks, added to as the transcript grows, so no read goes over the transcript again. There is no row for a session the program has not answered, and an edge that does not know the row drops it.
