# An address opened again reads as any open: no count of opens and no line from the third

- **PR:** #5782
- **Rules:** 84 (its sentence on a task's third open of one address, replaced in place); no new rule number, action, flag, error code or wire change, no client protocol minor or capability

`sylo browser open` used to count a task's opens of one address (without its fragment and a closing slash) and, from the third, add a line after its action line saying the address had been opened that many times and telling the task to write down what it needed from the page before it moved on. The count and the line are gone: an open reads as any open does, whatever the task opened before.

The line was a count that told the task what to do, added after a task lost what it had read on a page once its older steps folded and went back to the page for it. Change `browser-task-memory` fixed that where it happened: a folded step keeps what the task found, did and failed at, and the browser task's prompt tells it to write what it reads beside its commands. The host is still told of each open the box did, for where the task came from and which sites it opened; it answers nothing.
