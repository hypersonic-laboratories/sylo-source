# A plan that starts a task leaves the ask's one message to the task

- **PR:** the trusted start
- **Rules:** 239 and 172 amended in place (one sentence each, in `changes/intake.md` and `changes/reply_opener.md`'s terms); no new rule number, no wire change, no op, code, frame or capability, no client protocol minor. Lab-family modes only.

A trial found two stored messages for one ask whenever the intake plan started a task: the plan's first line, stored as the run's opener, and then the task's own result. A person who asked once read two replies.

**Rule.** In a lab-family mode, the first line of an intake plan that has an item starting a task (`new`) is shown as a live step and is not stored as a message. The task's result is the ask's one message, and a message whose plan started a task makes no model call of its own (the plan counts as handed on whole when a started task owns it). A plan with no item that starts a task (a steer, a stop, a hold) keeps the first line as the one stored message, as before, and `ackStands` is true only for those. A run started from a plan with no stored first line has no `opener` (rule 172: it is absent when the turn had written no words since the person's newest message). A task that fails or is cut off still says so in its own closing message, so an ask is never left with none. The default mode is unchanged: it has no intake plan.

The boundaries stay where they were: `ackStands` in `packages/loop/src/intake.ts`, `Turns.#commitAck` and `Turns.#intakeDone` in `packages/loop/src/turns.ts`.

The edge wire test `task-opener-wire.test.ts` now states the amended rule: a started task has no stored opener, so no run, reply, sync or page carries one. The plain-voice guidance for coding-session replies lives in the `sylo remote start` and `sylo remote send` manuals (the lab prefix has no room left under its 8500 limit).
