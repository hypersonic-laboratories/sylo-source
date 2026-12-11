# A done task's head is written once at its end

- **PR:** #2561
- **Rules:** 634, 874 (amended in place; no new rule number, no capability and no client protocol minor; the wire is unchanged)
- **Deep-gated:** yes

A task that ends `done` has its closing words read once, at its end, by one call to the background model, which writes the task's `summary` (rule 634: one
sentence of what it found, with its key names and numbers) and its `debrief` (rule 874, reinstated: up to three short sentences of what else matters). The
server checks both against the closing words, the title and the brief before it keeps or sends them: plain text on one line, a line at most 240 code points and an
account at most 400, no markup or em dash, and no number those words do not hold and no link or address the title and brief do not hold, so a page the task quoted can plant none; a line that fails the check, a call that fails or takes more
than 3 seconds, and a task with no closing words keep today's line, the first sentence of the first message the task wrote at its end, with no `debrief`.
A sentence of the account that fails the check is left out (the whole account, when none passes) and the line stands. An answer that is none, refused or failed is asked for once more inside the same 3 seconds. Both are made before the end is settled and are kept in the checkpointed end, so a restart tells the
same head and makes no second call.

`summary` since minor 48 and `debrief` since minor 88 are the members already on `run_end` and `run_detail` (`run_debrief: { minor: 88 }`, which `forMinor` lowers
below 88), so no connection needs anything new: a client draws the line and the account it is sent (`headWords`), and one below 88 gets the line alone. The server also
stops cutting a first sentence at 160 characters with an ellipsis, which rule 634 already forbade: a sentence over the bound (1000) is left out, never cut.
