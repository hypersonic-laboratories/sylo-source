# An agent the program resumes runs again

- **PR:** #2967
- **Rules:** 45 and 63 amended in place (how a background task starts and ends); no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes

When a program restarts, it settles every sub-agent the last process left outstanding as stopped, and a coordinator then resumes them by sending each a message. A host listed those agents `stopped` for good, so a session with seven agents working showed one.

The result of that call is now a second record that starts a task: a tool result of the program's own that names `revivedAgentId` (or `resumedAgentId`) puts that task back to `running`, unsettled, with no end, keeping what it was called and when it started; a task the host never saw start (before the 16 MiB it reads) is listed `running` from this record, called what the program's `Resuming agent <name>` says. A later notice, queued envelope, sweep or stop ends it again as for any task. A notice that ended it before the resume is not read again as an end when the program's queue records it a second time (the same text is the same notice). A message to an agent that is still running (queued for it) names no revived agent and changes nothing. A line the person typed is still no record of a start or an end, and a teammate's idle hold is unchanged (it is running from the resume until its own next idle note).
