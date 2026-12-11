# A turn moved to the background keeps its one task start

- **PR:** #2244
- **Rules:** 82 (amended in place; no new rule number, action, flag or code; no wire change and no client protocol minor)

A task cannot start tasks, and that holds for every task a person's request starts. A run that carries a moved turn on in the background (the lab loop moves a front turn on once another chat's message has waited 10 seconds on it, or at 45 seconds) is not a task's own work: it is the turn carried on, and it holds that turn's one unused start. Starts for one request stay at most one, since a turn that already started a task is never moved.

Its `sylo task start --browser [--in chrome]` goes through the same path as a turn's start, so every rule that bounds a turn's start bounds it: the Chrome gate and a refusal earlier in the same turn, the places, the limits. The marks of the successor come from the moved run's stored record and never from the request: the owners and what it reads, who started it, its skill, and its own brief and first words only when the run read nothing from outside the person's own words (when that is not known, they are dropped). A start that names a site the run read from outside is refused as a turn's is.

The moved run ends `done` at that step with no closing line of its own and takes no place once it has handed on, so the task starts now and never waits behind the run it takes over from; browser tasks still wait for Sylo's browser's four places. The task's report, or the fixed line of the result clock, is the chat's one result after the move line. The used start is written to the moved run's checkpoint before the task's, so a crash leaves at most a run that cannot start again, never two. A start refused for any reason clears it and the model reads the refusal as it would in a turn. The note a moved run reads names this start in place of voiding it. Every other task's refusal is unchanged, byte for byte.
