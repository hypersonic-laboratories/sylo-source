# A task's result always reaches its chat

- **PR:** #2178
- **Rules:** 82 (amended in place; no new rule number, action or flag, no wire change, no client protocol minor)

Extends I1 to `done`. A task that reports to the conversation and handed its result over has a clock of 90 seconds from its end, kept sealed with the checkpoints so it survives a restart or a deploy. When it is up and no message of your Sylo's own, other than a task's, has been committed in the task's chat since the end, Sylo commits one fixed line under the id taken from the task, `"<title>": <the first 300 characters of the result>`, and reads the presence again. A turn that tells the result in its own words first leaves the line unsaid. A line that cannot be written is tried again five minutes later, and the clock's alarm never holds the alarm running.
