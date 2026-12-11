# One loop: the default mode is retired, and the lab rules are the rules

- **PR:** #5495
- **Rules:** 110, 130 and 131 (no rule is renumbered; no wire changes with this file)

There is one loop, and every account on every deployment runs it (`docs/architecture/loop-modes.md`). A custom connector (rule 110) is no longer
"lab-only": rule 131's "only on a deployment that honours loop modes and only in a lab-family mode" is dead text, and where it is offered is the
place's to say. Dead with it: the refusal of rule 130 "from work that has read outside content in the default mode", and rule 131's counts per person
(servers, accounts, tools, proposals a turn and a day, calls a minute and a day), which are not the account's spend ceiling. A connector's tokens stay
sealed and never reach the model, and a call that costs still goes through the metered layer.

The deletion rewrites the rules in place and takes no rule number for it.
