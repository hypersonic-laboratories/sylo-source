# A budget refusal for an occurrence already released ends that occurrence alone

- **PR:** #5021
- **Rules:** 50 (amended in place; no new rule number, route, code or vector; the Worker is unchanged; deep-gated)

Your Sylo keeps the id of the root an occurrence was released under. A `budget_exhausted` for an occurrence it holds that mark for, under the same
root, can only be the occurrence's own four releases (rule 15, rule 30's step 6), which a run cut off and asked for again by several activations
spends. That occurrence ends, the person is told in the journal that it was skipped, nobody is asked to sign again, and the next occurrence is asked
for as usual. A `budget_exhausted` with no mark, or a mark under another root, is a root whose `releases` are gone, and still asks the person to sign
the routine again (rule 42). A mark lost to a crash falls back to asking, the safe side.
