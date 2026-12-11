# A fact tells the day it was said

- **PR:** #2395
- **Rules:** 1015 amended in place; capability `fact_day` (`CAPS`), no new minor and no new rule number; deep-gated

A fact a sweep or a deep import keeps is dated by the local day of the message it came from: the server seals that day with the fact (rule 472) and it has always been what recall, the tidy and the pages go by. It was told to no client, so a device could only show the day the fact was kept, which for a fact read from an imported history is the day of the import.

On a connection that said `fact_day`, a `note`, a listed note in a `notes_page` and the note a `receipt` shows may hold one more optional member, `day`: the person's local day of the message the fact rests on, `YYYY-MM-DD`. A fact with no known day (one the person wrote, or one kept before days were sealed) has none. A connection that did not say `fact_day` is sent the note without it. `day` is never an expiry and never moves `at`, the time the fact was kept: a device shows `day` as when the fact was said and `at` as when it was brought in.
