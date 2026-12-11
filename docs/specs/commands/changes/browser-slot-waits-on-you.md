# A browser task waiting on the person keeps its window and holds no slot; the box holds at most twice the slots in windows

- **PR:** #2372
- **Rules:** 82 (amended in place; no new rule number, action or flag, no wire change, no capability, no client protocol minor; deep-gated)

A browser task that waits on the person (a question, a sign-in card, a hand-over, or their holding the browser) used to hold its slot of the cloud browser in all but one case, so tasks queued for minutes behind a captcha nobody had seen yet. Now none of them takes a slot: the slots (`BROWSER_SLOTS`, 4) count the tasks that work, and a task that waits on the person keeps only its window, which the person needs to see the page. A browser opened for the person (rule 100) is no task waiting on them and keeps its slot as before; a task in their own Chrome still takes neither slot nor window of the cloud browser.

Windows are bounded in memory: the cloud browser holds at most twice its slots in windows (8), those of tasks waiting on the person included. A task asking for a window past that waits as one waits for a slot, with the same line (`Waiting for the browser`), which then also says how many tasks are waiting on the person.

A task the person answers goes on at once in its own window, even when every slot is taken, and counts against the slots again from that moment: it never waits for the browser a second time, and a new task waits until a slot is free. This replaces the sentences of rule 82 "When the person answers it, it waits for a place as a new one does, and goes on when one is free" and "A task waiting on a sign-in card, on a hand-over, or on the person's holding of the browser keeps its place", and the line about a place free "when that task has asked the person a question and paused" now reads: a place is free when a task that had it ends, or when it waits on the person in any way. What an answered task reads first when another task used the browser meanwhile (`Another browser task used the browser while you waited. Observe the page to see it as it is now.`) is unchanged.

A restart reads a task parked on the person (a card, a hand-over, their hands) as holding its window and no slot, never as queued, whatever order the runs are read in: once they answer it goes on at once. A hand-over frees its slot at the moment it is asked, not when the slice ends.
