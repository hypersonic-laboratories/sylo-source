# A routine's card that only asks to sign it again says so

- **PR:** #5007
- **Rules:** 111 and 113 (amended in place; no new rule number, no client protocol minor)

Capability `routine_resign`. An open routine card that your Sylo opens only to have a device sign the routine again, with the same id, schedule and scopes and nothing changed (key release spec, rule 42), may carry `resign`: `why`, one of `ends` (its signing ends within two weeks), `expired` (it ended, and an occurrence was refused for it) or `budget` (the occurrence's releases were spent), and `ends`, when its signing ends, for the first two. The card is still a routine card with `routine` set and signs exactly as before: `resign` is not part of any signed object, so a device shows it and signs nothing more. A device shows such a card as a request to keep the routine running, never as a change. Only an open card carries it, and a connection that did not say `routine_resign` in its `hello` is sent the card without it and reads it as it always read it.
