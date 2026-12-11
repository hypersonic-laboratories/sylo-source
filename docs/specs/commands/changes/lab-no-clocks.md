# In lab, the loop sets no clock, cap, redirect or start rule of its own

- **PR:** this change
- **Rules:** none claimed. It changes what lab does where the loop times, caps, redirects or refuses work; no new flag, no wire change, no client protocol minor or capability

In lab (and so the modes spread from it) nothing in the loop's own code tells a chat turn or a task to hurry, answer shorter, stop looking, wait, or start somewhere else, and none refuses a command or a start for a count or a clock:

- a chat turn is no question turn: no 25 s read hold, 40 s clock or answer-by time, no refusal of a look-up, no sentence count, no thinking override;
- after a task starts, the turn's commands are not counted or refused, and a remote write goes through; no note tells it to end, to wait for the worker or that the person has waited; a worker is told neither that they have waited a minute nor how far the chat above sets its job;
- no overlap judge reads a task start, and a later message's start of the same job is not held once (rules 82 and the status question's change);
- the web is not closed after failed commands and the Mac is not closed after the person's own use of it; a reply may run any number of commands;
- a task may start, steer, cancel and peek at tasks (rule 82's "a task cannot start tasks"); what it starts carries the task's own source and none of a person's marks;
- a start past the queue's guard waits for a place; a start the person's own turn did not make is not refused their Chrome (rule 140); a brief reaches its task whole (no 800-token cut);
- a browser task is neither rerouted nor told it circles, is never asked about or ended for standing still or for a check for people that stands, and a held watch's card is not forced open at 45 s;
- a turn counts no change of a note or a page against a turn's few or the day's (rule 51), a second reaction in a turn is not refused (rule 129), and a reply is not dropped for words that look like a stale status;
- a status or about question is answered by the model, with no packet, no sentence cap and no recall check;
- code does not write the outcome of a failed task or turn over what its model wrote;
- a person's messages restart the model call as often as they write.

What stays in lab: how many tasks go at once and the queue's wait, one task per ask, the end of a run that repeats the identical command, the person's own stop, a Slack turn's gates, and the account's spend ceiling and metering. The default mode reads every one of these as before. The prompt's tasks and browser lines that say a task starts no task are for the prompts' own change.
