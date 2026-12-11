# The box's time has no day cap of its own: the account's ceiling bounds a job's box

- **PR:** #5559
- **Rules:** 196 amended in place (the commands spec's rules 88, 100 and 126, its change of the same slug); no new rule number, op, member or minor; not deep-gated

A box a job holds was stopped at the first alarm after the box's time in the person's day was used up or the person had no Sparks left. The box's day cap is gone (the commands spec, change `box-time-has-no-day-cap`), so a job's box is stopped at the first alarm after the person has no Sparks left, and by nothing else: its time is booked to the person's day as any hold's is, and the account's ceiling is the one bound on it.
