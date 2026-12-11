# The cloud browser's time has no day cap of its own: the account's ceiling bounds it

- **PR:** #5559
- **Rules:** 88, 100 and 126 amended in place, and the browser-box spec's rule 196 (its change of the same slug); no new rule number, op, code or frame, no capability, no client protocol minor; the error `limit_reached` with `The browser's time for today is used up` and `Their browser's time for today is used up` is gone, and the vector `error-browser-day-time` with it; not deep-gated

The box's time up in the person's UTC day had a cap of its own: 12 hours of working time (a deployment's setting, `BOX_DAY_MINUTES`) and 6 hours of time held up by nothing but a task waiting on the person (change `waiting-task-keeps-the-day`). Both are removed, with the setting and the day's two counts they were held to. The account's spend ceiling is the one spend limit, and the box's time is spend: it is booked to the account's day every few minutes while the box runs and at its stop (`spend.box`, Sparks category `browser`), except a task's idle tail, which is Sylo's, as before.

At the ceiling the box is as it was: with no Sparks left no box starts (a task's call finds none and is `browser_unreachable`; `sylo computer` says `The computer's time for today is used up`, rule 126), and a box a job holds is stopped at the next alarm (the browser-box spec, rule 196). A box running past twelve hours of a day, or held up past six by a waiting task a live view keeps open, goes on, and every minute of it is booked. No box is parked, and no start or hold refused, for its time in the day.
