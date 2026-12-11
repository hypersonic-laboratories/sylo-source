# Each chat runs its own turn

- **PR:** #5599
- **Rules:** 24, 31, 55 and 56 amended in place; capability `chat_turns` (`CAPS`), no new minor and no new rule number

A message in one chat no longer waits for the turn of another: each chat runs its own turn, side by side, and the message "Finishing something in another chat, then this." is gone. With the
capability `chat_turns`, `presence` carries `turns`, the chats with a turn showing (each `{ thread }`, `{}` for the main chat, in the order the turns began), and `stop` may carry `in`, the chat whose
turn it stops (`{}` is the main chat); a `stop` with neither `in` nor `runId` stops every chat's turn, which is also all a connection that does not speak the capability can ask. `turns` is dropped
for a connection that did not say the capability, and a client that speaks it shows a replying mark and a stop in the chat whose turn runs, not in every chat. A client reads "another turn began, so
this one ended" within one thread only.
