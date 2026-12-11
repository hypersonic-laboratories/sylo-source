# A task names the turn that started it

- **PR:** #2288
- **Rules:** 172 amended in place; capability `reply_tasks` (`CAPS`), no new minor
- **Deep-gated:** no

A delegated reply has two writers: the turn that opens it and the task that finishes it. A client can only draw them as one reply if the server says which turn a task belongs to, so a task now carries the name of the turn that started it.

With the capability `reply_tasks`, `run_start` and `run_detail` carry `turn` (the turn that started the run, when a turn did; a routine, a hub app, an import or a helper has none), and so does every `message` of your Sylo's that the run wrote (it carries `runId` and `turn` together, which a `message` could not before), in a sync, live and in a `messages_page`.
A connection that did not say `reply_tasks` is sent all of them without `turn`, so an older client never meets a member, or a pair of members, that it refuses.
The server emits `turn` only once the runs layer sets it, so this change is inert until then.
