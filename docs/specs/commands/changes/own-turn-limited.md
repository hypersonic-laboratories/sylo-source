# In lab, a person's own turn is limited by what it read itself for their notes and their Personal Info

- **PR:** #2801
- **Rules:** 57 and 169 (amended in place for a mode that keeps its work; no new rule number, op, code or frame, no capability, no client protocol minor; deep-gated)

A mode that keeps its work (lab, which runs only on staging and locally) replays earlier turns' records, and a record of a turn that read outside content (a mail, a page, their coding sessions' lines) marks every later turn in its window as having outside words in view. Rule 37 counts that as limited work. Two things that reach only the person were refused an ordinary ask of theirs by it: `sylo note forget` (rule 57) and a Personal Info write, which took only what their message stated whole (rule 169).

From this change, in a mode that keeps its work (the turn's own mode, the one the egress gate keys on), those two are limited in a turn of the person's own (`Turns.ownersTurn`: their typed, dictated or tapped message, never a reaction or a greeting) only by what the turn itself took in: a read that rule 37 marks, a mark a sweep dropped, or a read of their coding sessions (rule 175's `remote` mark). Outside words only in view from earlier turns' records, a tracked reply or a heads-up no longer limit it (`Sylo.#ownTurnLimited`).

`sylo note forget` in such a turn (outside words only in view, nothing read by the turn itself) is allowed only when the topic is in the words they typed or dictated in this turn, whole words in any case (`Sylo.#mayForget`, the reader `#theirWordsOf`); a subject only a page or a heads-up names is refused as before, whatever they answer. A turn with no outside words in view is as it was.

Personal Info: the value provenance check (its value and every word beside it are theirs, no primary or `--other` from outside, `--back` refused) runs in every turn as before. Because the write is no longer limited by words only in view, a heads-up in view can now steer a `details remove`, a choice of `--primary` among values they already keep, or a label change in their own turn; it still cannot plant or overwrite a value.

Unchanged: the box computer (rule 122: a replay-only turn's `sylo computer run --network` and `computer mcp` stay offline or refused, as limited work's, so that code a page or heads-up proposed never runs with the box's sign-ins), a send, share, invitation or call to anyone else (rules 37 and 72, the recipient rail and the egress check), the Mac's reads (device rule 26), choice cards, Remote (rule 175), every task, the default mode and so production.
