# A background task says what it cost

- **PR:** #2361
- **Rules:** 844 amended in place (the `remote_lines` `tasks`); capability `remote_task_facts` (`CAPS`), no new minor and no new rule number; device-host spec change `host-task-facts` (rules 45 and 63); deep-gated

A task in a `remote_lines` `tasks` may carry `facts`: `{ model?, startedMs?, endedMs?, tokens, uses }`, the host's own sums for it (a model word of 1 to 64 plain characters, times in milliseconds since 1970 up to the year 2100, tokens and tool uses as whole numbers).
A connection that does not say `remote_task_facts` in its `hello` is sent the tasks without them, the rest of the frame as it was. The edge names the facts whenever the host does, and an older host or edge names none.
The facts are the host's records added up, shown as the person sees them in the Mac app: `model · duration · tokens · tool uses`.
