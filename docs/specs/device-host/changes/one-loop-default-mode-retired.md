# One loop: the default mode is retired, and the lab rules are the rules

- **PR:** #5495
- **Rules:** the lift of a held call (item 13 of the frames list, "From 1.22"), and every change file here that says "in the default mode", "in a loop mode" or "in lab" (no rule is renumbered; no wire changes with this file)

There is one loop, and every account on every deployment runs it (`docs/architecture/loop-modes.md`). Where this spec or a change file gives a
behaviour for the default mode and another for a loop mode or lab, the latter is the rule and the former is retired: "the edge sends none in the
default mode" is dead text, and a lift is described as the loop sends it. Which computer runs code is the person's choice for each machine, and that
stays: it is part of who the person is, decided where a host joins, never a limit on the work that follows.

The deletion rewrites the text in place and takes no rule number for it.
