# A page too long for one look says how to read the rest, and a dialog the browser answered Cancel says no command answers OK

- **PR:** #pending
- **Rules:** 84 (amended in place; no new rule number, flag or code, no wire change)

A page whose lines do not fit in a result ends with the browser's `[more not shown: <n> more lines]`, which names no way on. From this change a
`sylo browser` result whose page was cut carries one line before the page (after its action line, where the line of a reopened address goes) that says
so and how the rest is read: `sylo browser observe --find "<words>"`, and where the mode has it (lab) `--section "<a heading>"`. A look that `--find`
or `--section` already narrowed and that is still cut says to use more exact words. The line is the command line's own, in both loop modes; the
browser's result and the flags are unchanged.

A result whose action line holds the browser's own account of a confirm or a prompt of the page's that it answered Cancel (the browser-box spec, rule
32, change `page-dialog-told`) carries one more line there: the browser answers Cancel to such a dialog and no command can answer OK, so pressing the
same thing again brings the same dialog. The line says what the browser did, not what the page made of it. The account is read with every quoted text
taken out of the line first, so a page's words that copy it add nothing; an alert adds none.
