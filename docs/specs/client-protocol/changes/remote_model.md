# A session says the model it last answered with

- **PR:** #2441
- **Rules:** 844 amended in place (the `remote_lines` `model`); capability `remote_model` (`CAPS`), no new minor and no new rule number; device-host spec change `host-session-model` (rule 63); deep-gated

The `remote_lines` that answers a read of a session may carry `model`: the model of the session's last assistant answer, a word of 1 to 64 plain characters, as the computer's records name it.
It is what lets the composer show a model for a session the person started on the computer, where the client did not choose one. A session with no answer yet, a run, a task's read and a host that names none have no `model`.
A connection that does not say `remote_model` in its `hello` is sent the frame without it, the rest as it was.
