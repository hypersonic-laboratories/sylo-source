# How a page is written is a manual, so a document asked for in the chat is written in the turn

- **PR:** #2949
- **Rules:** 190 (amended in place; no new rule number, action, flag or code, no wire change, no client protocol minor)

`sylo doc show` prints how a page is written from the build, the same for everyone, and writes nothing (rule 198). A turn asked for a page reads it first, as the prompt says, and it took one of the front turn's four steps. It now counts for the loop's steps as a step that only reads manuals, as `sylo app search` and `sylo app help` do (rule 190): free while the run has free steps left, and its result says it read a manual. Its page and its gate are unchanged.

The loop's own part, which no rule of this spec holds: a front turn's steps that only wrote pieces of a page (`sylo doc write --more`, or more of a page it began so) don't count toward its four, up to four of them, since each piece needs the id the one before printed; and a front turn out of steps that reached for a document (`sylo doc show`, the write's manual, or a write) with none ready has one more step to write it, told so once. A turn that never reached for one ends at its steps as before, and the notice that it ran out of room stays for that.
