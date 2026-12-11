# In lab a task is built like the main thread: it starts tasks, asks with a card, reacts and reads attachments

- **Rules:** 83, 149, 167, 192, 195 and 372 (amended in place for the lab mode; no new rule number, action, flag or code; no wire change and no client protocol minor)

In the lab mode (no gates) a task is given what the main thread's turn is given, through one builder of the commands' context, whoever started it. Its command line is the main thread's line plus `sylo browser`, the same whether the task holds a browser or not; it no longer has the narrower `sylo task` of a browser task.

- **`sylo task`.** A task starts, steers, cancels and reads tasks as the conversation does, and a task it starts may start one. It still asks, steps and finishes as itself.
- **`sylo chat ask`.** A task opens a choice card in its own chat and the command returns at once; the tap arrives as the person's message in that chat, to the conversation. A task that must wait for an answer asks with `sylo task ask`.
- **`sylo chat react`.** A task reacts, once, to the message of the person's that started it; a task no message of theirs started answers that it has none to react to. `sylo chat reply`, `lead` and the rest still belong to a turn's next message.
- **Attachments and the feed.** `sylo chat file` reads what was attached in the task's chat, `sylo files` takes what was attached, and `sylo feed` changes the feed's brief, as in the main thread.
- **Skills and notes.** A task saves a skill, and changes and removes notes, as the main thread does.
- **A turn nobody's message started** (a card's outcome, a heads-up, the turn a reaction hands on to) has the books of the person's own turn, which a task already has with no gates. A turn that read words from Slack is unchanged.

The default mode is as it was.
