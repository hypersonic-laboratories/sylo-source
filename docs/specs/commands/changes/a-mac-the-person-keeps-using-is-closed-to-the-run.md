# A Mac the person keeps using is closed to the run after three turned-away commands

- **PR:** this one
- **Rules:** none new (no new flag, code or operation, no wire change, no client protocol minor or capability)

In lab, a run whose `sylo mac` commands (other than `look` and `status`) are turned away three times in a row because the person is using their Mac (`person_active`, the person's takeover, or `obscured`) is refused every later acting `sylo mac` command at once, as `limit_reached`, without sending it to the Mac, and the model is told to say plainly that it needs the Mac for a minute and to stop. A `sylo mac` command that works ends the count. The run's own limits stay as they were; this one is `RunLimits.macInTheWayMost`.

The help pages of `sylo mac look` and `sylo mac contacts-find` now say that driving a window is slow and stops whenever the person uses their Mac, that a lot of data goes through the command that reads it in one go even when the person said to use the computer, and that `contacts-find` cannot export the whole book.
