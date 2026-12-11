# A repeat slept through fires as its latest missed time

- **PR:** #5666
- **Rules:** 880 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A repeating reminder whose times passed while the alarm did not come (a computer asleep, an object not woken for days) still fires once, and now fires as the latest of the times it missed up to now. Before, it fired as its oldest missed time: a daily reminder slept through for three days was not notified even when that day's time was ten minutes ago (the oldest was days past the 75 minutes a notice is asked within), and its message said it was due three days before. Its notice is now the one sealed for that latest time, asked for when that time is within the 75 minutes, its owed message says that time when it is late, and it goes on to its next time after now as before.
