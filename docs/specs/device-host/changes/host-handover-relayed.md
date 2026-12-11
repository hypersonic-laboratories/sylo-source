# A session driven from Sylo is handed over, and quiet means the transcript is quiet

- **PR:** #2734
- **Rules:** 118 amended in place (items 2 and 3: what the person said, and when a session is quiet); no new rule number, op, argument, code, wire member or vector, no client protocol minor
- **Deep-gated:** yes

The handover built its digest from the old "typed by the person" test, which never counts a turn the program marks `isMeta`. A turn relayed to a session by a peer is marked so, and that is how Sylo types into a live session, so a session the person drove only from Sylo had no turn: no digest, no `host_unit`, nothing in the Journal. It now asks the one classifier of rule 63, as `describe`, a session's name and the search of its words do: typed and relayed turns count; another session's message, a task notification, a reminder, a compaction summary and a helper's line do not. A turn of pictures or files alone is a turn said as `[picture]`, `[PDF]` or `[file]`. The note this host writes after a message it sends with files (`The person attached these in Sylo ...` and one path line each), and the Pod's `[Sylo attached ...]` note, are cut by the classifier from their first sentence to the end, even when a line of them is not exactly the form written (a name with a line break); a turn of files alone is the markers. The rule for a script's turns is unchanged.

The quiet clock was the registry record's last activity. The desktop app of the program leaves its record stale (sessions it called `busy` for a day were written every minute), so such a session counted as quiet while it worked, and, its record never changing, was not looked at again. The clock for a handover is now the newer of the record's and the transcript file's last write, read only for a session that is not over and whose record says it is quiet; the sessions the phone lists keep the record's own time.

A desktop release is needed for this to reach a Mac.
