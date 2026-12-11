# A teammate idle for a short gap is still running

- **PR:** #2435
- **Rules:** 45 and 63 amended in place (the state a background task is listed in); no new rule number, op, code or wire member, no client protocol minor
- **Deep-gated:** yes

A teammate reports idle after each of its turns (a peer message of type `idle_notification`) and is often given more work within seconds. The host used to list it as `finished` at every such note and `running` again when its own transcript grew, so a device's Tasks circle flickered.

A teammate is now listed `finished` only once its last idle note is 30 seconds old (`ended` is still the note's time, not the moment the hold ran out); until then it is `running`. Its own transcript growing past the note still makes it `running` at once, and a session whose program is gone still lists nothing as running. Sub-agents and commands are unchanged.
