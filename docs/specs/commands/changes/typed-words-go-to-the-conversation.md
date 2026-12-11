# In lab, what the person types in a chat goes to the conversation, never straight into a task that waits on a question

- **PR:** #2987
- **Rules:** none amended and none new; a loop-mode switch (`typedToTurns`) on staging's lab loop alone, no op, code or frame, no capability, no client protocol minor; not deep-gated

Since a lab task's question is always asked in the task's own chat (`tapAsks`), the old guess in `Runs.#target` (one task waits on a question, only the person has spoken since, and the message is 20 words or fewer and not a question or a stop: it is that task's answer) was armed for every short message typed in that chat. A note to keep, a note to forget or a new work email typed there went into the waiting task's mail, which cannot change notes or details, so the task refused it and asked its own question again.

In a mode with `typedToTurns` (lab and the modes derived from it) that guess is off. What the person types is read by the conversation: its intake call weighs it against the board, and an answer to a task's question reaches that task as a steer the conversation makes, while a note, a detail or a new job is done by the conversation with its own commands. A message reaches a task directly only when it names one (`message.runId`, a steer the turns made) or is a tap on that task's own question. Messages that waited in the queue stay with the turns as well. The default mode and production route as before. See `docs/architecture/loop-modes.md`.
