# A turn's command waits a few seconds for a phone that is slow to sign or on its way back

- **PR:** #5664
- **Rules:** 45 (amended in place; no new rule number, action, flag or code, no wire change, no client protocol minor)

A phone that had just launched cold, connected and signing requests, was answered that the phone was needed for a command in the person's
conversation, and the same request ran four minutes later. A turn's command waited what was left of 2 seconds from the turn's ask, and nothing at
all when no device was connected at that instant: a phone launched cold or woken in the background takes a few seconds to sign, and one that is
reconnecting (its hello or its sync under way) is not yet counted as connected.

A turn's command now waits what is left of 7 seconds (provisional) from the turn's ask. With no device connected, it waits the same when a full
device was connected within the last minute (provisional): a connection open but still in its hello or sync, or one that closed that recently while
the Sylo was awake. A phone away for longer, or one the Sylo has not seen since it woke, is answered at once as before, so a person whose phone is
off never waits. Tasks and routines keep the 20 seconds; the ask kept open for 5 minutes and the conversation told when the phone answers are
unchanged.
