# The intake call is told the person's routines, so a routine ask is left to the turn

- **PR:** the intake routines change
- **Rules:** 239 amended in place (two clauses, in `changes/intake.md`); no new rule number, no wire change, no op, code, frame or capability, no client protocol minor

"Run my Heads-up now" read like work that needs many reads and is not on the board, so the intake plan started a task named "Run Heads-up". A task cannot start a routine (only the person's live turn can, rule 77), so it wrote the output by hand. The turn's own model already does this right (`sylo schedule run --id`); the intake call took the ask away from it.

- The call's user message holds a `<routines>` block between `<board>` and `<message>`: a JSON array of the titles of the person's routines (the person's own signed words, one line, at most 60 code points each, at most 20, angle brackets mapped), or `(none)`. The titles come from the routine desk (`RoutineDesk.titles`: the rows `schedule list` reads, less the stopping and the cancelled, and less any whose words do not open), by `TurnsHost.routineTitles`, which the edge offers only in a mode that keeps the work ledger.
- The instruction names `<routines>` and says that running one of them now, or a question or change about one, is `answer`, never `new` and no `question`. With every item `answer` there is no first line, so the turn's model reads the "left for you" receipt and runs the routine.
- A host that cannot read the titles reports it through `failed`, and the call goes on with `(none)`. The `intaken` report counts the titles (`routines`), never their words.
- Unchanged: the closed set of commands (no `schedule` action, so the plan never starts, changes or stops a routine), `ownersTurn` on `runNow`, the default mode and production, the system prompt, and every receipt word.
