# A person who never chose a number of tasks at once has 32

- **PR:** (this PR)
- **Rules:** 1000 amended in place, and the `prefs` table's `tasksAtOnce` row; no new rule number, frame, member, capability or client protocol minor

The tasks that go at once for a person who never set `tasksAtOnce` are 32, the most a person may choose, where rule 1000 and the `prefs` table said 10. The server has used 32 since #3105 (`TASKS_AT_ONCE_DEFAULT`), which amended the commands spec's rule 82 in the same way (change `unpaced-app` there); this brings the client protocol's text to it. The member, its range of 1 to 32 and the frames are unchanged, and a person who chose a number keeps it.
