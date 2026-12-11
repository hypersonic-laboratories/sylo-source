# A one-time reminder that fired is kept, sealed, for 48 hours

- **PR:** #5666
- **Rules:** 878, 880 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A one-time reminder whose message has been written is no longer deleted at once: its row stays in the object's table, state `fired`, its text sealed under `core` exactly as it was set (the same envelope, never sealed again) and the time it fired in the clear beside the other times the table holds, for 48 hours (`FIRED_KEPT_MS`), so `sylo remind list` can say it fired (the commands spec, rule 195, change `fired-reminders-listed`). It is in no `reminders` frame, so a client sees nothing new, and it never fires again: the alarm reads only active rows. The alarm deletes it once the 48 hours have passed, and asks to be woken then; one whose message is still owed (no keys since it fired) stays until the message is written, and is then deleted on the same pass if its 48 hours are over. A row whose words cannot be opened while keys are held is deleted as before. A device's `reminder_cancel` or `sylo remind cancel` of its id deletes it.
