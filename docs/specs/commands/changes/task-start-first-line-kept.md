# A plan that starts a task stores its first line the moment the task starts

- **PR:** a task's first line is kept the moment it starts
- **Rules:** 239 and 172 amended in place (their one-message sentences, as `one-message-when-a-task-starts.md` set them); no new rule number, no wire change, no op, code, frame or capability, no client protocol minor. Lab-family modes only.

`one-message-when-a-task-starts.md` left a task's whole ask to the task's result, so a browser task showed nothing kept until its result, minutes later, where an acknowledgement belongs within 20 to 40 seconds.

**Rule.** In lab (`LoopMode.taskAck`, `MessageTurnWay.taskAck`), the first line of an intake plan that has an item starting a task (`new`) is stored as the person's message before the task starts, as it is for a steer, a stop or a hold, and the task's run names it as its `opener` (rule 172). The task's result is a second message, after it. A plan that leaves an item to the turn's model (`answer`) still shows its first line only as a live step, so a turn that replies has one reply. The router and the default mode are unchanged.

The boundary stays `ackStands` in `packages/loop/src/intake.ts` (its `keepsTaskAck` argument) and `Turns.#ackOf`.
