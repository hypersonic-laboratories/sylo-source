# The apps keep a hidden connection for a message waiting on its ack, and on the web

- **PR:** (this PR)
- **Rules:** 1018 amended in place; no new rule number, no wire change, no capability, no minor

Rule 1018's apps kept their connection through a short trip to the background only while a live browser view was open, and let go of it at once otherwise. They now also keep it, told `hidden` `true` as before, while a message of the person's waits for its `ack` (rule 19): a connection still opening is kept too, and is told hidden after its `welcome`; the app lets go a moment after the last `ack`, or at 30 seconds, by its own timers. On the web an open connection is kept through every such trip, so switching tabs and back is not a new connection and a whole sync. A connection whose server cannot be told (below minor 189) is let go of at once, or about a second after it opens when it opened inside the grace.

These holds are the app's own: the device's native keeper, which a live view uses (it covers the window when the app goes inactive on iOS and runs a service on Android), is not engaged for them, so they end only by the app's own timers. Where those timers do not run in the background (Android), a held connection stays open, the `ack` come or not, until the system takes the app's network (about five seconds after the app leaves the screen, from Android 15), the server lets go of the hidden connection at 60 seconds, or the person is back: the server's 60 seconds bound it. A system that suspends the app (iOS) ends the hold with the app, and the message goes on the return, as before.

Notifications do not change: a hidden connection is counted as no one looking (backend API spec, rule 111), as it was for a view.

Nothing about the frames changes; a server reads the same `visibility` frames as before.
