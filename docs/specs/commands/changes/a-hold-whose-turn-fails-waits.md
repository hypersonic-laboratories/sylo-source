# A hold whose turn fails waits instead of being taken again at once

- **PR:** #6388
- **Rules:** 232 amended in place; no new rule number, action, flag or protocol change

A turn that fails before it says anything gives back what it took. A hold given back was due again in the same moment, and the ledger asked for an alarm at once, so the next turn took it and failed the same way, for as long as the model was away or the day's limit stood.

A hold given back now waits as the person's own messages do: until a turn of theirs is answered, or a device connects and brings the keys again. It is then offered once more. It isn't dropped, and there is no limit on how often.
