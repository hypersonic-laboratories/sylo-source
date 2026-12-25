# A task that goes on starts no new browser until it uses one

- **PR:** #6391
- **Rules:** adds to rules 82 and 105 (what a browser task that waited on the person goes on with); no new rule number, command, argument, code or wire op; not deep-gated

A browser task holds your Sylo's own browser while it works, and that browser parks after about 35 minutes of waiting on the person. A task that went on after the park used to start a new one at once, which then ran for its whole 30-minute tail, also when the task had nothing to do but say one line: its sign-in had ended with the browser, or the person had called it off.

Now a task that goes on takes the browser it left only while that one is still up. After a park, the task's first use of your Sylo's own browser starts the new one, with the person's saved logins in it: a browser command, a sign-in, a fill, a payment, or asking the person to take over. A task that has ended never starts one. A task that starts still has its browser started with it.
