# An ended task's detail says what it took

- **PR:** #2768
- **Rules:** 322 amended in place (`run_detail`); capability `task_record` (`CAPS`), no new minor and no new rule number
- **Deep-gated:** yes

Nothing a person could read said how many model calls a task made, how many tokens it read and wrote, or what it cost. The account's diagnostics keep those
numbers for a task's end, but on a line that names no task and lasts 500 lines or 7 days. With the capability `task_record`, the `run_detail` of an ended task that made at
least one model call carries `record`, a strict object of six whole numbers and nothing else:

- `calls`: the task's own model calls, its wrap-up included (at least 1).
- `steps`: the things it did among the steps its record keeps (not the person's words, not its messages), at most 400.
- `input`: tokens it sent fresh. `cached`: tokens the provider read from its cache; the model read `input + cached`. `output`: tokens it wrote.
- `sparks`: its cost, in the unit the usage page uses (rules 576 to 583); a dollar amount never reaches the wire. It is everything booked for the task, the same bookings the usage page adds up (below).

`calls` counts replies of the model and `steps` counts the commands those replies ran, and a reply may ask for several commands at once (a lab task up to ten), so `steps` may exceed
`calls`; the invariants are `calls >= 1` and `steps <= the task's commands`, never `calls >= steps`. A task that asks for three commands in its first reply and answers in its second has
`calls` 2 and `steps` 3, and its page shows both as they are.

A server makes it only for the tasks of a loop mode that keeps a record (lab's; staging runs lab, the default mode keeps none). It makes it once, when the task ends, and keeps it in the
task's sealed record. A task that is still going, an import, a phone call and a task from before this change have none. A connection that did not say the capability is sent
the frame without `record`. Nothing here is a word of the task or of the person: no title, site, command, model or provider name.

`sparks` is the task's whole cost, one number: the owner of every booking is decided at the meter (the guard's task, or the task whose work is in scope), and the same booking that
adds to the usage page's week and Tasks, Browser, Images, Video, Calls and Connectors rows adds to the task's row, so the two cannot differ. It is its model replies and command fees, the press check,
its head and summary, its searches and connectors, the browser's press, question, form and mail-link checks made for it, and for a task in the cloud browser its share of the box's running seconds
(the seconds are shared evenly among those holding the box, and a browser task's share goes to the task or tasks working in it; a box held ahead of any task is the first task's). The box's last
seconds, and a call in flight when a task was stopped, are booked after the task's end and make its record again from the same row (`record`, the `run_end` and `run_detail` `sparks` and the
page's Cost follow it), so a figure told once may rise by exactly what the usage page's rows rose by, and a row of those pages never rises while the record does not. The box's idle tail after the task
is nobody's. The `sparks` of `run_end`, `run_detail` and a helper's `run_update` is this number and no other. Nothing but the tally of dollars is kept for it, under the task's id, for the most recent 256 tasks.
