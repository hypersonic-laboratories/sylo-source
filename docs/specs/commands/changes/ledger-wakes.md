# `sylo ledger hold` waits for a time, and a due hold wakes the chat

- **PR:** (this PR)
- **Rules:** 232 (amended in place; no new rule number, action or protocol minor; two flags on an existing action)

`sylo ledger hold` gains `--in` (a gap: `15m`, `2h`, `3d`; 1 minute to 31 days) and `--at` (`YYYY-MM-DDTHH:MM` on the person's clock; within the next 31 days). At most one of `--after`, `--in`, `--at` is given; none keeps the hold as it was (shown first on the next message, never waking anything). `--at` needs the person's time zone and says so when it is not known; `--in` needs none. At most 20 holds that wait for a time are open at once; past that, a time under a minute away, past, or beyond 31 days is refused with a reason. The answer gives the time in words (the day and the clock as a person says them) for the model to say as written.

A hold that is due, because its time came or because the task it waited for finished well, starts a turn in the chat it was set in, with the board as it stands then: the turn is told to do what the hold says from what is true now, and to close it with `sylo ledger close`. Such a turn took none of the person's messages, so it can set no hold of its own (rule 1033): a wake never sets the next one. `sylo remind add` is for a fixed line shown at a time; its description now points to `sylo ledger hold --in` for telling them how something stands at that time.
