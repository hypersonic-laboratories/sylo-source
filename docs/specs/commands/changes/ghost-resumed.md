# A resumed ghost chat is work with outside words in view

- **PR:** #5142
- **Rules:** 37 (amended in place); no new rule, no new flag, no new minor; deep-gated

A ghost chat (client protocol, rules 1127 to 1134) whose transcript the app re-sent because the object lost its copy is treated as work with outside words in view for the rest of that ghost, even in the lab mode: the object cannot prove the transcript is what it once said, so the limits on a send, a share and an invitation apply. A v1 ghost runs no command at all (it has no tools), so the limit is held in the object's record of the ghost (`resumed`) for the day a ghost gains tools.
