# Staging's bench accounts browse from the United States

- **PR:** #5953
- **Rules:** none (no rule, op, code or vector; the box runs where its Sylo runs, as before)

A box runs in its Sylo's own Durable Object, so it browses from that Sylo's jurisdiction: the United States' in production, the EU's on staging.
Bench runs are made on staging, so they saw sites from an EU address and lost tasks to region blocks that production's box doesn't meet (a probe
of 102 Shopping-bench sites that failed on staging found 73 load from production's box). Staging now reads a Worker secret, `US_SYLOS`, the
account ids (at most 16) whose Sylo is created in the United States' jurisdiction instead: the bench accounts. Every other staging account, and
every other deployment, is where it was. A Sylo moved this way is another object, with none of the first one's storage, so only an account that
starts over on every run belongs on the list, and its old Sylo is erased first (a bench reset does it), so none of that object's alarms (routines, mail checks, the box's tail) goes on firing unreachable. The edge's backup bucket stays staging's (rule 180): a moved Sylo's box backs up there as before.
