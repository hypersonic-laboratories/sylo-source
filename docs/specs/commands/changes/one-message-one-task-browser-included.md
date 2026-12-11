# In lab, a message's browser job rides its one task too

- **PR:** #5531
- **Rules:** 82 and 239 (amended in place for the lab mode; no new rule number, action, flag or code; no wire change and no client protocol minor)

Change `turn-is-not-moved` left a browser job beside a plain job of the same message as a task of its own. Since change `every-lab-task-leases-a-browser-at-its-first-call`, every lab task has `sylo browser` and the conversation's command line, so nothing a browser task can do is out of a plain one's reach, and two tasks for one message each answered the whole ask on their own.

From this change, in lab, a message's browser job and plain jobs are one task: the second and later jobs ride the first task's brief as "Also:" lines, and the task is started with `--browser` (with `--in` and `--url` as the first browser job had them) when any of its jobs is a browser job, so it opens where that job would have. Jobs in two different browsers (their Chrome and your own browser) stay two tasks, as a task leases one browser; before this change the second of them rode the first's task and worked in the wrong browser. A code job, a watch and an act stay as they are. The default mode's plan is as it was.
