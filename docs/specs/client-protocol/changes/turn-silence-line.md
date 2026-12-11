# A turn the person waits on never shows nothing for more than 10 seconds

- **PR:** #2267
- **Rules:** 55 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A turn the person's own words started that has sent nothing 10 seconds after its oldest message arrived (or after its chat was last told a message of theirs waits) shows one line itself, "Still on it, one moment.", as a `step` frame of kind `other` (`running`; it ends with the turn's first word or the turn) through the turn's own reply target, never as a message: it carries the `thread` of the messages the turn took, it is stored nowhere and a reload shows none, and the turn shows it at most once. A turn tried again or carried on after a restart on the same messages does not write it a second time. A reaction, a greeting, a follow-up and a task's report are not waited on and write none. (A message that waited behind another chat's turn is no longer told so: each chat runs its own turn, see `chat_turns`.) No frame or field changes; the line is an ordinary `step` frame (rules 57 to 60, which now also say that the words a turn's model writes before a command are such a step).
