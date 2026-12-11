# A watch ask is the plan's reading in any language, and a watch runs on the days the plan read

- **PR:** the watch-model-read change
- **Rules:** 239 amended in place (the watch act of `changes/intake-watch.md`); no new rule number, no wire change, no op, code, frame or capability, no client protocol minor.

The watch act was kept only when the person's message also matched an English pattern of watch verbs and things worth watching (`WATCH_ASKS`), and its time only when an English pattern found a clock time in the message (`CLOCK_NAMED`). So "avísame si baja el precio de..." or a Korean ask never opened a card, and every watch ran daily.

- The intake plan's watch act gains `"days"`: the words `sylo schedule create --days` takes (`mon` to `sun`, `weekdays`, `weekend`). Code keeps only those, each once; `daily`, an unknown word or none is every day.
- That a message asks for a watch, how often and at what time is the plan's reading of it, in any language. The host (`OwnActs`) no longer looks for watch words or a clock word in the message: it holds the act's `text` and `title` to the person's own words (every word of three letters or more and every number), once for each message, as before.
- The card's one command carries a `--days` for each day the act names, and `--days daily` when it names none; `--at` is the act's `HH:MM`, or 09:00 when it gives none.
- A task's closing check of a met target reads the words that started it only when a watch the plan read rides the task (its card open or reserved), never from a pattern over those words.
- Unchanged: the card is a proposal the person's device signs, with no allowance and no read scope; one watch for a message; the reply's fixed line.
