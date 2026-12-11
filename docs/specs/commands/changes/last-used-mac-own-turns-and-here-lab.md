# In lab, only the person's own turns set the Mac used last, a message written from a Mac goes to that Mac, and the Mac's name is cleaned in the "Went to" line

- **PR:** this one
- **Rules:** none new (no wire change, no client protocol minor, no capability; not deep-gated). Follows the several-Macs change (#2840).

Where a loop mode is in effect (staging's lab), with several Macs online and none named:

- **Own turns only set the Mac used last.** A turn that has a message of the person's own in it (`Turns.ownersTurn`) records the Mac it chose or went to as the one used last. A run or a task never does: it uses the Mac used last, or the one that connected most recently when none is kept, and leaves it as it was, whether the Mac was picked for it or chosen by its own `sylo mac use`.
- **A message from a Mac goes to that Mac.** When the message the turn answers was written from one of the person's Macs (the same signal `sylo mac use --mac this` reads), that Mac, when it is online, is used ahead of the one used last. `HostPicked.why: "here"` makes the "Went to" line say "the Mac the message was written from", `HostView.fromHere` marks it in `sylo mac status`, and the status note says commands go to it. A Mac the person names or chooses still wins, and a message from a Mac that is away falls back to the Mac used last.
- **The Mac's name is one clean line.** The "Went to" line prints the name with newlines, control and format characters turned into spaces and at most 60 characters; a name with nothing left reads as "a Mac".

The default mode, which production runs, passes none of this: it behaves and words everything as before and keeps no Mac used last. The floor is unchanged: the pick comes only from the person's own Macs, where their message came from and their own past use, never from content; nothing new reaches a private network or a local file.
