# No change of a note or a page is counted, in a turn or a day, and a routine's run has no count of steps or commands

- **PR:** #5806
- **Rules:** 51, 52 and 65 amended in place, with the places that named rule 52's counts (rules 54, 56, 57, 60, 63 and 99, the table of codes and the notes on what bounds a steered model); no new rule number, action, flag or code, no wire change, no client protocol minor

The loop stopped counting a note's changes when it became one loop: every work changes and removes notes and pages, and nothing took one of a turn's five or the day's twenty. The rules and the help pages still said "at most 5 changes or removals a turn and 20 in any 24 hours"; they now say what is true.

- **Rule 51.** An action that changes or removes a note runs in any work: a turn of the conversation, a background task or a routine's run.
- **Rule 52.** One note a call, and `sylo note forget` the one action that removes several; no change or removal is counted in a turn or across turns, and none fails with `limit_reached` or `unavailable` for a count. Nothing of a note's changes is kept beside the notes (the times the day's count kept go).
- **Rule 65.** A page is written, corrected and forgotten wherever a note may be changed, and none is counted.
- **Help pages.** `sylo note forget` no longer says it is "counted as one change of the turn's 5", and `sylo page correct` and `sylo page forget` no longer open with where they run and how many; the vectors `describe-page-correct`, `describe-page-forget` and their help pages follow.

A routine's run (and a look routine's, the client protocol's rule 988) is no longer held to a count of steps or of commands a reply (16 steps and 5 commands a reply for a routine, 12 and 5 for a look). It ends when it is done, on twelve identical laps, at its own spend ($0.25, or $0.08 for a look: what the routines' day holds back for each run under way) or on the account's day ceiling, as a chat turn's background run ends.
