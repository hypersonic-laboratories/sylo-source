# An event says whether it is all day

- **PR:** #5925
- **Rules:** rule 76 amended in place (the kind `event` gains the optional member `all_day`); no new rule number, operation, tag, object type or error code
- **Deep-gated:** yes

An action object of kind `event` may hold `all_day`, a boolean, as Google Calendar and Apple's calendars mark an event. `true` is an all-day event: its `start` and `end` must
then each be a whole number of days since the epoch in UTC, 00:00 UTC of its first day and of the day after its last, and an object of `true` whose `start` or `end` is
any other instant is refused (`invalid_object`). `false` is a timed event of those instants, whatever they are, so an event from one 00:00 UTC to the next is no longer
taken for a day. Any other value is refused. An object without it decodes and verifies as before, and an approval of one made before this change still verifies; what it
means is the commands spec's (rule 142), which reads such an object as it did. New cases: `action-event-all-day`, `action-event-timed-at-midnight`,
`action-event-all-day-not-midnight` and `action-event-all-day-not-bool`. Every earlier case is unchanged.
