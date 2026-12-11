# A chat turn is never moved to the background

- **Rules:** 82 (amended in place; no new rule number, action, flag or code; no wire change and no client protocol minor)
- **Superseded in part:** a browser job beside a plain one rides the message's one task from change `one-message-one-task-browser-included`

The change `moved-turn-hands-on` is retired. A chat turn runs to its end: nothing carries it on as a background task after a time or a number of rounds, so no run stands beside the task the turn's own start made, and a run that is moved from a turn no longer holds "the turn's one unused task start". A task still cannot start, steer, cancel or peek at tasks. A turn that wants work done in the background starts one task with `sylo task start`, as before.

In lab, one message is one task: when the intake plan splits a message into several jobs that would each start a task, the second and later jobs of the same message ride the first task's brief as "Also:" lines (a code job, a watch, an act and a browser job beside a plain one stay as they are). The default mode's plan is as it was.

The run and task frames are unchanged; a client that holds a `parent` on an announced run keeps doing so for a helper.
