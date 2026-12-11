# A one-time reminder that fired is listed as fired, not read as never set

- **PR:** #5666
- **Rules:** 195 (amended in place; no new rule number, action or flag, no wire change, no client protocol minor); the client protocol's 878 and 880

`sylo remind list` goes on, after the reminders still to come, with `Fired in the last 48 hours, once each and done:` and one line for each one-time reminder that fired in that time, the latest first, as `<id>: fired <day> at <time> (<zone>): "<text>"`; with none still to come it says `None still to come.` before them, and `No reminders set.` only when there is neither. Before, a one-time reminder's row was deleted once its message was written, so after it fired it read exactly as one never set: asked whether the reminders it set were saved, a Sylo read a list holding only what was still to come, said none were, and offered to set them again while the person's app showed them firing that afternoon. The book a turn reads gains `fired()`, beside `list()`, which the to-do list and the other readers of the active reminders do not read, so Tasks and its counts are unchanged.
