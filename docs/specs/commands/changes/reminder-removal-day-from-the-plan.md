# A reminder removed or moved by its time takes its day from the plan's date

- **PR:** this one
- **Rules:** none new; this changes how code reads the day of a reminder's removal or change by its time alone (change `lab-reminder-removal-by-id`). No wire change, no client protocol minor or capability.

Code read the day of a reminder named by its time alone ("Cancel my 3pm tomorrow") from the plan's words, by matching "today" and "tomorrow" in English. A message in any other language, or one that named the day another way ("Friday's 3pm"), got no day, and its time matched every day.

1. **The plan gives the day as a date.** A removal or change act may carry `"date":"YYYY-MM-DD"`, the day the person names the reminder that exists by, read from `<now>` as a reminder's own date is. Its words leave that day out ("my 3pm tomorrow" is `"words":"3pm"` with tomorrow's date). A date that is not `YYYY-MM-DD` is left out.
2. **Code reads no day from the words.** A time alone matches on the plan's date when it gave one, and on any day when it gave none. A day word the plan left in the words is words that name no reminder, which the turn's model picks by id (`model_picks`), as for any words that name none.
3. A change's own `to.date` is unchanged: it is the day the reminder moves to.
