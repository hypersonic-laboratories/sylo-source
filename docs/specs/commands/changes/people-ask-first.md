# Ask first before messaging a contact

- **PR:** the one that adds this file
- **Rules:** 37, 74, 280 and 282 amended in place. No new rule number and no vector changes
- **Deep-gated:** yes (what outside words can send to another person)

With the people spec's 1.12. A message to a contact, `sylo people tell` or `ask`, asks for a yes when the work has read outside content.

- **Rule 280.** Clean work sends as before, with no card. From work that has read outside content or has it in view, or where that can't be read, nothing is
  kept and one approval card opens with the contact and the exact words. A yes keeps that item for that contact, once. There is no pre-approval for it.
- **Rule 280, the object.** Its `connection` is `contact-` and the contact's record id, by which a device tells it from an email.
- **Rule 280, tasks and routines.** A task started by such work, and Try again of one, ask too; so does work such a task passed words on to, or that has its words
  in view, and a routine's run given what an earlier run said, unless that run was clean. What a clean routine's run said opens no card. This is kept beside the
  outside mark for this rule alone: the web-address check, the notes, the traces and limited work read the mark as before.
- **Rule 280, not covered.** What such work wrote into core memory, a to-do, a reminder or Personal Info; a note, a page or a document of a task that only this
  rule counts; a reply that restates a reply of such work once the first is out of view; and, for a turn or a task in an old chat, a reply the lists have let go.
- **Rules 37 and 74.** Their lists of what opens a card name this one.
- **Rule 282.** `withdraw` never asks: it sends no words.

**Tests.** `apps/edge/src/people-ask-first-wire.test.ts`: clean work, each covered route, a mark that can't be read, a yes on two devices and after a restart,
Not now, a card whose time ran out, and a contact removed or blocked meanwhile. `packages/cli/src/namespaces/people.test.ts`,
`apps/edge/src/contact-asks.test.ts` and `packages/loop/src/runs.test.ts` hold the parts.
