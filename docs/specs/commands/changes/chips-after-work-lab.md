# In lab, quick replies come under a reply beside work, and under a step cap's wrap-up

- **PR:** #2942
- **Rules:** none new (no new action, no new flag, no wire change, no client protocol minor or capability; lab loop mode only)

**The change.** Quick replies under a chat turn's reply were asked for only when the turn changed nothing (a note or a reaction aside) and finished within its steps. In lab, most replies sit beside work (a send, an event, a write) or close a turn its step cap wrapped up, so most had none. In a lab chat turn they are now asked for there too. What still has none: a reply that holds a block of its own, a turn that started a task, a turn that was stopped, failed or moved on, a follow-up, and a reply under a notice. The call that picks them is unchanged and still picks none where no button plainly fits.

**Where.** `chipsAsked` and `chipsOutcome` (`packages/loop/src/chips.ts`) with `afterWork`, set by `MessageTurnWay.chipsAfterWork` from `LoopMode.chipsAfterWork` (`packages/loop/src/modes.ts`), read in `Turns.#buttonsAfter` (`packages/loop/src/turns.ts`). Any loop mode but the lab family is as before.
