# A note's day carries its month and year

- **PR:** #5690
- **Rules:** none amended; no new rule number, no op, code, frame or capability, no client protocol minor; `sylo note add`'s `--text` description and the line every fact writer is told change; not deep-gated

A note said as "away from the 7th to the 18th" was kept with no month or year, and a later run read the days in another month. A note's words resolve their relative days in code ("yesterday (7 May 2026)"), and recall shows the day each note was said, but a day given by its number alone was copied as written, as the writers were told to keep numbers exactly as written. `sylo note add`'s `--text` now says a day is written with its month and year (`"the 7th (Dec 2026)"`), and the line the intake's keep and the sweep write facts by says a day given by its number alone has the month and year it falls in beside it, from the day it was said. The person's own words stay as they wrote them.
