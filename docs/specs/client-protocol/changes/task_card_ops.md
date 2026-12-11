# The task card's Undo and Try again, with no message

- **PR:** #5129
- **Rules:** none added; capability `task_card_ops` (`CAPS`), no new minor
- **Deep-gated:** no

A to-do your Sylo added shows as a one-line card with Undo, and a task that failed shows a card with Try again. Both used to send a chat message in the
person's name ("Take X off my To Do", "Try X again") for your Sylo to read. With this capability neither sends a message or has any wording read:

- `todo_op` has a fourth op, `remove`: `opId` and the item's `id` (the `target` of the card's receipt), and no other member. Your Sylo takes the item off the
  list as a chat's removal does (kept sealed, neither told nor counted), tells every connection the new `todos`, and answers the asking connection with
  `todo_result` (`done`, or `unknown` for an item that is not on the list). An item already off the list is answered `done`. It counts against the minute's ops.
- `run_retry` (`runId`) starts a task that failed or was stopped again as a new task, from its title, emoji and brief as the run kept them, in the chat it began
  in. It has no answer: the new task arrives as a `run_start`, and a run that cannot be started again (it is going, it is gone, it is not a task the
  conversation started, it kept no brief, or it was started again already) changes nothing. The brief is never marked the person's own and the start reads no
  outside content, so the new task is as limited as any task nobody typed.

A connection that did not say the capability is refused a `remove` with `invalid_frame` and `run_retry` with `unknown_frame`, and a build never sends either
to it: the card then offers no Undo and no Try again, as nothing it could send would be silent.
