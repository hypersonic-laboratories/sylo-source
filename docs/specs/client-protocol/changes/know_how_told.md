# The app can show the standing instructions the person gave

- **PR:** #6347
- **Rules:** capability `know_how_told` (`CAPS`), no new minor; 817 and 818 amended in place
- **Deep-gated:** no

A lasting rule the person told their Sylo ("never book before 9am") was kept sealed and used in every turn, but the only way to see it was to ask in chat. `know_how` now carries `told`: those instructions, newest first, each with its number, its words and when they were last set. They go to the connection that asked, on the person's own full devices, as the notes do.

They are read only on this wire: the person changes or drops one by saying so in chat, as before, and `know_how_forget` with `all` leaves them. When the brief can't be read the notes are answered without `told`, so a client never shows "none" for a list it did not get. A connection that did not say `know_how_told` is sent the frame without it. Logs hold a count.
