# A browser task's folded steps keep what it found, did and failed at, and its pictures go at the folds

- **PR:** #5764
- **Rules:** 84 (its sentences on what a browser task reads of its pages, pictures and older steps, amended in place; no new rule number, action, flag, error code or wire change, no client protocol minor or capability)

A browser task's steps older than its 8 newest fold, 10 at a time. A folded block used to read as a line a step (the step's words, at most 400 characters, then its commands with the head of each answer). It now reads, inside the same one fence on the person's side after the same system note, in three parts by step: what the task found (its reply's words, at most 800 characters, or where it wrote none the head of its thinking, marked `(thinking)`, at most 300), what it did (each command that answered, with the head of its answer) and what it tried that failed (each command whose answer was an error, with the error's head). The part is read from the answer's error flag alone. The note, still code's own words only, names the parts and says that the first message (the person's own words and the brief) is the job over the folded lines and any summary. A block still never changes once folded, so the model's cache reads every call up to the newest folded block byte for byte.

On the call a block folds on, and once at the 8th step, the pictures of every step before the 2 newest are left out, each for the line that says so, with the text of its answer kept. Before this change every picture of the up to 17 steps not yet folded was read; now a task that looks at every step reads, from its 8th step, 2 to 11, and what it reads of them changes only on the calls a fold already changes.

Rule 84's sentence "the last three pages its commands answered with whole, while together they come to 40,000 characters", which change `browser-batch-trim` replaced without amending it, now says what the batch trim does at a task's own mark.
