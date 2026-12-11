# A task's end says when the account's limit stopped it

- **PR:** #5765
- **Rules:** 507 amended in place; no new rule number, frame or client protocol minor

Capability `run_end_limit`. A `run_end` whose run failed because the account's limit refused its model call may carry `reason` `sparks_out` (the week's Sparks)
or `day_limit` (the day's ceiling). The reason is the limit that refused the call, as the model layer named it then, not the account's state read again when the
run ends: calls in flight are held against the week while they run, so a call can be refused while what is booked still leaves room. The run's own line in the
chat names the same limit. A client shows the words for it on the task's card and row ("I ran out of this week's Sparks", "I reached my limit for today") in place
of the plain words for a failed task. A connection that did not say `run_end_limit` in its `hello` gets the `run_end` without the reason. The `run_end`s of the sync
(rule 154) carry none, as before. Nothing is refused that was not refused before: the limits, the ceiling and the calls they refuse are unchanged.
