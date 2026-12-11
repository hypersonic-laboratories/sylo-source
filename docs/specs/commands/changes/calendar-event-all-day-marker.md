# A calendar event says whether it is all day

- **PR:** #5925
- **Rules:** 142 and 143 amended in place (`sylo calendar add` and `change`), with the crypto objects spec's change `event-all-day` (rule 76); no new rule number, flag, code or frame; deep-gated (it changes an action object)

**Rule 142.** `sylo calendar add` writes the event's kind into its object: `all_day` `true` with `--all-day` and `false` without. An object whose `all_day` is `true` is written to the provider as days, and one whose `all_day` is `false` as instants, so a timed event from one 00:00 UTC to the next (an hour-less day for someone on UTC, or a booking that runs midnight to midnight) stays timed: until now any object whose `start` and `end` were both whole UTC days was written as an all-day event. An object without `all_day`, proposed before this change and carried out after it, is read as it was: all day when both times are whole UTC days.

**Rule 143.** `sylo calendar change` writes `all_day`, the event's kind as it read it, into its object. Carried out, a change whose object's `all_day` is not the event's kind as read again changes nothing (`not_allowed`, as for an event whose guests changed); an object without it keeps the check it had, whole days for an all-day event.
