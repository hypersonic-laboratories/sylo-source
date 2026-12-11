# An ended task's detail says how many files it kept

- **PR:** #2959
- **Rules:** 322 amended in place (`run_detail`); capability `task_kept` (`CAPS`), no new minor and no new rule number
- **Deep-gated:** no

A task that saves files to the person's Drive left no line on its own page saying so. With the capability `task_kept`, the `run_detail` of an ended task that kept at least one file the
person still has carries `kept`, a strict object of two whole numbers and nothing else: `files` (at least 1) and `bytes` (the sum of the kept files' sizes).

The count is read from the Files table by the task's work key. Deleting a file lowers it, and past the days the Drive's task lines are kept (14) the task is forgotten and the line goes. A
file in an app's own folder carries the app's key and is never counted for a task. A task that is still going, one that kept nothing and one past those days have no `kept`. A connection that
did not say the capability is sent the frame without it. Nothing here is a name, a type or a word of a file or of the person.
