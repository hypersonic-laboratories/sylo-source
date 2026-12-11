# A host that takes a session its own run writes by id says so

- **PR:** (this change)
- **Rules:** one marker op appended last, `code_session_runs`; no argument, no new rule number.

`code_session_first` says the host takes a session id for a start and reaches the person's sessions by id. A host from before this change excluded from that every session one of its own runs prints (a run it started for the person), so `code_session_type` and `code_session_read` of such a session were refused `not_found` by the host's policy before anything was written.

- **`code_session_runs`** (a read of nothing: no argument, no folder, no Ask). A host lists it exactly when `code_session_type` and `code_session_read` of a session that one of its own runs writes resolve to that run's folder and are served: a live run takes the words on its input (never a second program beside it), an ended run's session is resumed, and the transcript reads like any other session's. The model's `code_session_send` and `code_sessions` still never take a host run for a session of the person's own.
- **Your Sylo, for a host that lists `code_session_first` and not `code_session_runs`.** It does not give such a host a session by id when it holds a run for that exact session (a kept carry-on's `resumes`, or the run a session-first start made): the words go as `code_send` to that run, under the same key, and a read as `code_events` of it. Any other session the host refuses by id is answered `host_old`, so the app says "Update Sylo on <computer>". Never mapped by folder or time.
