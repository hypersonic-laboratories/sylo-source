# Today's conversations are lines of Today, and a finished one says it is over

- **PR:** #2736
- **Rules:** 1046 amended in place; capability `journal_today` (`CAPS`), no new minor and no new rule number; deep-gated

Today's `live` lines (rule 1046) were one line for each unit going. A conversation was a line only while a turn worked in it, so a day of chatting read as nothing between the turn ending and the night pass that writes its item. The server now sends a line for every conversation held today that has no item yet.

On a connection that said `journal_today`, a line in `live` may hold one more optional member, `over`, always `true`: the conversation's turn is over, it is not going, and `since` is the time of its last message. A line without `over` is going, as it always was; of the conversations only the one a turn is working in is such a line. The lines are in the words the conversation already has (its title, or the person's own newest words of it, cut), made by no model. The going lines come first and the over lines follow, newest first, at most 12 in all. A conversation that already has an item today is that item and has no line.

A connection that did not say `journal_today` is sent no line with `over`, and no `live` member when none is left, so an older app never draws a finished conversation as working. A device with the capability shows an over line by its last-message clock time, counts it among the day's things, and counts only the lines without `over` as going.
