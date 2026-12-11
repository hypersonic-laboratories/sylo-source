# In lab, a turn that opened a card of choices has no quick replies under it

- **PR:** #3052
- **Rules:** none new (no new action, no flag, no wire change, no client protocol minor or capability; lab loop mode only)

**The change.** Quick replies under a reply beside work (`chips-after-work-lab.md`) repeated the choices of the turn's own question card (`sylo chat ask`) in a second row; on staging it happened on every question turn that got buttons. A turn that opened that card is now never asked about, with or without `afterWork`: the card is the question.

**Where.** `chipsAsked` (`packages/loop/src/chips.ts`).
