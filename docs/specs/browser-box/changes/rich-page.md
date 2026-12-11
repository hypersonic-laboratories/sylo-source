# A rich layout for the observation: dialogs first, tables kept, what a cut left out

- **Rules:** 33, 34 and 35 amended in place; 197 new
- **Browser-box spec:** 1.89; `hello.minor` 38 (`RICH_PAGE_MINOR`)

A long page cut at 20000 code points lost what comes last in the document, and that is where dialogs and toasts are usually appended; a table was
flattened to a run of text lines with no columns; and after the cut only a count of lines was left. From minor 38 the ops that answer with an
observation take `layout` `rich`, and `observe` takes `section`:

- The open dialogs, alerts and named status regions are written first, once, whole, at depth 0.
- `table`, `row`, `cell` and `header` are listed (no ref, a name not needed), so columns line up.
- When lines are cut, `[not shown: 4 link, 2 button, 1 field, 30 other; headings "A", "B"]` stands before `[more not shown: ...]`: counts by group and
  the first ten headings of the cut part, each a masked JSON string of at most 60 code points. The box keeps room for it within the 20000.
- `section` keeps the lines of one heading or dialog, up to the next heading of the same or higher level.
- The box logs the count of frames it did not enter for the depth limit, which stays 3, with no word of a page.

A call without `layout` is written byte for byte as before, the five new role words are never listed for it, and a checkout's read never sees them.
The reader of an observation accepts the new roles and the summary line, which is valid only directly before the last line. Every 1.88 case is unchanged.
The edge sends `layout` only where a lab mode asks for it and the connection is of minor 38 or later.
