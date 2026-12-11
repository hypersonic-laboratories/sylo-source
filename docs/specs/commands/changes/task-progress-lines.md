# A task a person started says its current step in the chat while it works, never notified

- **PR:** #2292
- **Rules:** 82 (amended in place; no new rule number, action or flag, no wire change, no capability, no client protocol minor)

A task that reports to the conversation sent nothing to the chat until it ended, so a long task left the person with only the conversation's first answer and a step chip they had to open. From this change, a task that a person's own message started and that reports to the conversation (not a quiet run, a routine's run, a check-in, an app's own work, or a browser opened for the person) says the step it is on in the chat, in the words the step chip shows (rules 277, 280 and 635), under these limits:

- at most once in 15 seconds of quiet in its thread: the line is said only when the newest message of that thread, whoever wrote it, is at least 15 seconds old, and a task's own earlier line counts;
- never the same line twice in a row, and never while the task waits for a place or the browser, waits on the person's answer, or the person holds the browser; a browser task says the pages it opens and the calls it makes, not who holds the window;
- it is an ordinary `message` of your Sylo with the task's `runId`, so no wire change; its `messageId` begins `progress-`, which is how the rest of the system knows it;
- it is no notification: a phone is not pushed for it and the desktop window shows no system notice for it, as for the step chip;
- it is never a task's result: the memory step that reads a finished task's latest message skips it;
- it is in no model's history: neither the conversation's nor a task's chat read includes it, so no model takes it for words to repeat or for the task's result. The task's held report still goes to the conversation, which voices it.

The line is the step label and nothing else, so it shows no more than the step chip already shows on every device. It is not kept on the task's checkpoint: a restart may say one more line.
