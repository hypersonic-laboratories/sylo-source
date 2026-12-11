# One loop: the default mode is retired, and the lab rules are the rules

- **PR:** #5495
- **Rules:** the `music` row of the apps table and the paragraph that offers it "only where the mode carries the lab capability `music`"; the pod's writer "in lab alone"; and every change file here that says "in lab" or "in the default mode" (no rule is renumbered; no wire changes with this file)

There is one loop, and every account on every deployment runs it (`docs/architecture/loop-modes.md`). Where this spec offers an app, a capability or
a writer "in lab", "in lab alone" or "where the mode carries" it, the condition on a mode is dead text: what is offered is offered by the place alone
(a deployment or a home), and what a Hub app may make your Sylo do is bounded by the account's spend ceiling and not by a count of its own.

The deletion rewrites the text in place and takes no rule number for it.
