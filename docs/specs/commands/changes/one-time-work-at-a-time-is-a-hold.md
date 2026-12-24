# Work done once at a time is a timed hold, and the manuals say so

- **PR:** #6347
- **Rules:** 77 and 232 amended in place; the success lines of `sylo remind add` and `sylo ledger hold`; no new rule number, action, flag or protocol change

`sylo ledger hold --in` and `--at` already wake the chat for one piece of work at a time the person names, but the manuals of `sylo remind add` and its answer sent any work at a time to `sylo schedule`, whose routines repeat and wait for a signature. A person who asked for one check in five minutes got a daily one, or none.

The pages of `sylo remind add`, `sylo schedule create`, `sylo schedule run` and `sylo ledger hold` now say which is which: work done once at a time is a hold, work that repeats is a routine, and a routine is run once later by a hold whose `--then` names it.

They also say what a hold does not do. The turn it starts needs a session's keys, which go an hour after the person's last device disconnects and at a restart. A hold that falls due without them waits for a device to come back, and one over 24 hours late wakes nothing and stays on the board. Rule 232 said a hold was not for a time of day and named neither `--in` nor `--at`; it now has both, and this. The answer to `sylo ledger hold` says it too, so the person can be told; a hold with no task and no time is answered with the fact that nothing wakes the chat for it, where it used to say the chat would.

Nothing is refused, and when a hold falls due or wakes a chat is as it was.
