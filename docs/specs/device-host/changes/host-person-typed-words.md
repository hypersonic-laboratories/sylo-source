# The person's own typed words reach any session they pick

- **PR:** #2486
- **Rules:** 64 amended in place (the `unguarded` refusal is `code_session_send`'s; `code_session_type` carries the person's own words), 3, 8 (person-only ops), 36 step 4, 62, 76 and the tables of the ops, their classes and their results gain a row; a new op `code_session_type`, appended after `code_session_follow`; no new rule number or code, and no client protocol minor (rule 844 names the op in its sentence for a device's words); deep-gated

**Rule 64.** `code_session_type { session, folder, text }` gives the words the person typed on their own signed-in device to a session they picked. It is `code_session_send` in every respect (arguments and limits, class, target, setting, Ask, reach under rule 62, `moved`, `ended`, the check that the session's inbox is its own, result) except that the session need not be one that asks before it acts: a session in `bypassPermissions` or `auto`, or one driven by peers alone whose added folders no snapshot tells, hears it, because it is the person at their own session, as at its terminal. It is never refused `unguarded`.
`code_session_send` is unchanged: the words of a command, a tool of the model, a routine or a task still go to a guarded session alone, and a session that is not guarded still answers them `not_allowed` with `unguarded` (fail closed).
In the host the two ops are one send, `begin_send`, which takes the guard as an explicit argument (`Guard::Checked` or `Guard::PersonTyped`) and changes nothing else; there is no second copy of the send.

**Rule 8.** The row of `code_session_type` is `code_session_send`'s with the member `personOnly`: it is the person's own word, and your Sylo places a call to it only for work that is a frame the person sent from a full device (or, since the client protocol's change `remote_any_client`, from a signed-in browser's companion). The only frame that does is a device's `remote_send` naming a session, which only a full device sends (client protocol, rule 844), the same notion `code_setup` relies on; a companion's is refused before it reaches the server's Remote. A command (`sylo remote send`, `start`, `resume` and the relay of the person's own message), the model's tools, a routine and a task never set it, and so never reach this op.
A host that does not list the op is sent the typed words with `code_session_send`, and answers `unguarded` for a session that does not ask, as before.

**Rule 36 (step 4).** The host refuses `code_session_type` to any origin but `turn`, as it does `code_setup`.

**What the host cannot check.** A device's frame and a model's call both reach the host as origin `turn`, so the host cannot tell the person's typed words from words your Sylo chose. Your Sylo is the boundary, as it already is for answering a run's tool requests (rule 59): `Hosts` refuses a `personOnly` op for any work that is not marked `person`, before a host is asked. The host keeps every check it can make: the session must be within reach (rule 62, `change` not denied), in the folder the call names (`moved`), not ended, its inbox confirmed to be its own, and the text within limits.

**Rule 76.** The box's code host does not list `code_session_type`.

Vectors: `check_args`, `classify` (with `personOnly`), `summarize` and `decide` cases for the op, including its refusal to a task, a routine and outside work.
