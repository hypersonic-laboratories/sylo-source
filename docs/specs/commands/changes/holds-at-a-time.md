# Holds: an ask with a time waits for that time, and `sylo ledger show --id` reads the one row

- **PR:** #2508
- **Rules:** 239 and 230 (amended in place; no new rule number, action, flag or frame, no capability, no client protocol minor; deep-gated)

Rule 239's intake plan could not carry a time, so "in 15 minutes tell me where the release table stands" was held with no time and waited for the person's next message, where the `--in` and `--at` of rule 232 had been built for it. From this change a `hold` item may carry `wait`, the time the person's words give: a gap (`15m`, `2h`, `3d`) or a clock time (`YYYY-MM-DDTHH:MM`) on their own clock, which the call is shown with the day, the date, the time and the zone (the Worker's `settings` zone, the one `sylo ledger hold --at` reads). The turn's code, not the model, builds the flag: a gap becomes `--in`, a clock time `--at`, and one thing is waited for, the time they gave before the task the item names (`--after`). A time that is malformed, under a minute ahead, past 31 days, on a date that does not exist, or on a clock whose zone is not known is dropped, and the hold is the one it was before, never a refusal. A hold given a time and no event is held on the person's own words. A hold set from outside words is refused as before, and nothing here makes a hold repeat.

Rule 230: `sylo ledger show --id <id>` reads the row `<id>` of the chat (and the tasks an ask names, to say how each stands), not the chat's closed rows, so an old row is found with one read however many rows closed since; a row of another chat is still not there. `--find`, `--closed` and `--all` are as before.

A hold that is due and is older than a day, and so is never offered to a turn, no longer asks the object for an alarm either: the object's start and the arrival of its keys use the same test for both.
