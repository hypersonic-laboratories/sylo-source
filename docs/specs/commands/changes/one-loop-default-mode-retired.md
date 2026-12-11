# One loop: the default mode is retired, and the lab rules are the rules

- **PR:** #5495
- **Rules:** 27, 37, 72 to 74, 79, 82, 84, 85, 107, 122 to 125, 131, 133, 139, 140, 149, 152, 153, 166 to 169, 173, 175, 176, 184, 192, 195, 207, 218, 219, 222, 223, 229, 230, 234, 236 to 238, 242, 243, 263 to 267 and 271 to 274 (no rule is renumbered here; no action, flag, code or wire changes with this file)

There is one loop, and every account on every deployment runs it (`docs/architecture/loop-modes.md`). Wherever this spec or a change file gives two
behaviours, "in the default mode" and "in the lab mode" (also written "with no gates", "in a lab-family mode", "staging's" or "where the loop mode
carries"), the lab one is the rule and the default one is retired. Nothing new is specified for the retired side, and a later change does not say
"in lab": it says what the command does.

What bounds a command is the nine pillars of `AGENTS.md`, each at one boundary: secrets never reach the model (rules 105 and 163 to 165 stand); a
payment needs a confirm on the person's device (rule 107 and the pay press of rule 85 stand, as the one approval); the account's spend ceiling and
metering; keys, sealing and intents; one object per person; zero data retention; identity (who typed it and from which device, the origin half of rule
37); the person's own settings (rule 57, left-out topics, and the sensitive mark stand); and the loop's end at 12 identical laps.

**Dead text, for the deletion that follows.** These rules, or the named part of them, describe only the retired side and go when the code that
implements them is deleted; until then they describe code no account reaches:

- **Approvals other than a payment, and work that is "limited":** rule 37's cards for anything but a payment, its limited work and its own-words test;
  72 to 74 (the level and the gate, asking first at Conservative, what Conservative doesn't ask about); the press holds of 85 other than a press that
  pays; 207 (sends); the limited-work refusals of 122, 123, 153, 175, 218, 219 and 223.
- **Rules about who asked and where:** the own-turn, own-words and "only in the conversation" clauses of 82, 166 to 169, 173, 176, 192, 195, 222, 229,
  234 and 237; the named-file tests of 124, 125, 131 and 139; the default clauses of 133, 140, 149 and 152.
- **The manual shown before a consequential command first runs, and a run held to a skill's commands:** 27 and 184.
- **Text that offers something "only in a mode":** 79, 230, 236 to 238, 242, 243, 263 to 267 and 271 to 274 say "where the loop mode carries" or "in
  lab"; the condition goes and the command stands, offered by the place alone (a deployment or a home) where it is not everywhere.
- **Counts and caps that are not the account's spend ceiling,** wherever a rule or a change file states one (so many a turn, a day, a task, a reply).

The change files in this folder that amend a rule "for the lab mode" stay as the record of how each rule came to read as it does; the deletion
rewrites the rules in place in `v1.md` and removes the retired half, and takes no rule number for it.
