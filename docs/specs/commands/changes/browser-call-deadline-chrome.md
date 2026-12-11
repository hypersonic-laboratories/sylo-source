# A browser call in their Chrome has one deadline for all its tries

- **PR:** #2482
- **Rules:** 86 (amended in place; no new rule number, action, flag or code on the wire, no capability, no client protocol minor; deep-gated)

Rule 86's deadline (budget and 45 seconds, `browser-call-deadline`) was kept for each try at their Chrome, and a command their Chrome did not answer is tried
again up to four more times with waits of 2, 6, 12 and 20 seconds between: one click could hold a task for the sum, about 6 minutes (the sign-in pilot's run 3,
"Clicked Email, took 6 min"). The deadline is now one clock for the whole command: every try, every wait between tries, the opening of a lost window and the
cloud browser it may go on in. Past it the call is answered `deadline` in the same words and nothing more is sent for it, so a try that fails slowly several
times in a row ends at the budget and 45 seconds like any other call. The person holding this task's browser, and a read that waits out a Chrome whose link is
away for as long as its session lasts (rule 88), are still no part of the call's time: the clock does not run for them, and a read's starts over in full once its Chrome is back (it does not resume with the time that was left).
