# A move back lets go of its hold when a write is refused for good or an ask is declined

- **Rules:** 995 and 996 amended in place (no new rule number, no wire change, no capability, no client protocol minor)
- **Deep-gated:** yes (a move back's put-back under intents)

A put-back of records the backend refused whole by its own code, one that is neither a refusal of the request itself (too large, not read as
sent) nor one another try may get past (its own failure, a rate, an intent or head it wasn't told of yet), ended the pass as if it could be
tried again: the next try got the same answer, and the Sylo held until the person's devices gave up. Each record of such a put-back is now set
aside, kept with its envelope as one refused in an answered put-back is, and the hold goes on to its end; so is a blob whose package file the
backend refuses so. What was set aside is tried again at a later session's step, and the computer keeps its copy until nothing is left or aside.

While it holds, the server also takes `intent_decline` for its own asks of a scope's sub-intent: the ask closes for every device at once
(`intent_request` `closed`), and the hold waits for that scope no longer, as it would once its minute ended. What is left of that scope goes
back when an intent naming it next comes.
