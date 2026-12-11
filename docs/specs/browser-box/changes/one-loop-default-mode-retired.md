# One loop: the default mode is retired, and the lab rules are the rules

- **PR:** #5495
- **Rules:** the calls sent "only where a lab mode asks for it" (the `apex` member from change `site-of-a-shared-host`, and the op added at minor 39), and every change file here that says "in lab" or "in the default mode" (no rule is renumbered; no wire changes with this file)

There is one loop, and every account on every deployment runs it (`docs/architecture/loop-modes.md`). Where this spec says your Sylo sends a call, a
member or an op "only where a lab mode asks for it", it sends it wherever the connection's minor allows: the mode condition is dead text. A fill still
comes from the person's device or the sealed copy and never from the model, and a press that pays still needs the confirm on the person's device.

The deletion rewrites the text in place and takes no rule number for it.
