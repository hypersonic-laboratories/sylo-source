# A coding session your Sylo started tells the main chat within seconds of finishing, blocking or asking

- **PR:** #4483
- **Rules:** 241 amended in place (lab's work ledger only); no new rule number, action, flag, frame, code, capability or device-host change

Rule 241's wake for a coding session your Sylo gave words or started changes in lab's work ledger only.

- A run of the host's own (`sylo remote start`, a fork) that finishes a turn is reported by its host within a second, so its wake waits 3 seconds, not 75. A session of the person's
  own keeps the 75 seconds (the host's minute between reports of one session, device-host rule 65). When the 3 seconds fall due, the run's newest lines are read once (within 3
  seconds): a background shell or agent still running holds the wake to the 75 seconds, and a read that fails or times out wakes. A lane woken less than a minute ago folds the long way.
- A run that stops at something only the person's computer can answer wakes the chat at once.
- The wake carries the session's last lines (at most 12 lines and 2,000 characters, as `sylo remote read` gives them, masked by the host), read when the turn takes the wake. They are
  the session's own words, outside content: the turn that reads them is limited as for a task's report, and they are never in the stored wake, a log line or a ledger row. The wake
  tells the turn to answer in one line, and when the lines could not be read it names `sylo remote read --id <lane>`.

Unchanged: the 30 wakes a day, one pending wake per lane, the fixed finish line, the default mode and production.
