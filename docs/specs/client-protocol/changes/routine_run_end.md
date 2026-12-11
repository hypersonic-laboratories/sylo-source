# A device is told how a run now of a routine ended

- **PR:** #2666
- **Rules:** 133 (item 5) and 134 amended in place; no new rule number, no client protocol minor
- **Deep-gated:** no (a new manual spend path, reviewed for security)

Capability `routine_run_end`. When a run now of a routine (rules 132 to 136) is over, your Sylo sends every connection of the person that said `routine_run_end` in its `hello` one frame, `routine_run_end`: `routine` (the routine's id), `ended` (`done`, `failed`, `stopped` or `too_late`) and `said` (whether the run committed at least one message that was shown).
It holds no text, title or count. A Heads-up (look) run that finds nothing writes nothing to the conversation, so before this a device never learned that a run it started had come to nothing.
A connection that does not say the capability is sent none: its lowering in `CAP_LOWERINGS` refuses the type as one its minor does not define (`unknown_frame`).

A run now is also refused `unavailable` (rule 133, item 5) once the routines' day or the account's day is spent, or the week's Sparks are used up while the person's own model is not answering, as an occurrence is skipped then; a button makes a repeat tap cheap, so the day ceiling that bounds scheduled runs bounds these too.

No minor changes: the minors closed at 1.273. No log holds more than the routine's id, the outcome and the flag.
