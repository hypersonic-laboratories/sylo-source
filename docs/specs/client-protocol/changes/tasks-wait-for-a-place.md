# The person's number of tasks at once is how many go; any number more wait for a place

- **PR:** #2239
- **Rules:** 1000 (amended in place; no new rule number, no wire change, no capability, no client protocol minor; deep-gated)

In rule 1000, the sentence "and as many may wait for a place (the commands spec, rule 82)" reads, from this change: "and any number more wait for a place, up to the queue's guard (the commands spec, rule 82)". The person's number of tasks at once says only how many go at once; it no longer sets how many may wait, so a start past it is never refused for want of a place. The preferences, the `prefs` and `prefs_set` frames and their range of 1 to 32 are unchanged.
