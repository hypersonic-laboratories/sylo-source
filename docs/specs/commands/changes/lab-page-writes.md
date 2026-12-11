# In lab, `sylo doc write` fits a page to its limits instead of refusing it, says nothing of where the card is, and keeps one page per title in a work

- **PR:** the pull request that adds this file
- **Rules:** amends `sylo doc write` (rule 96's refusal of a page that does not read cleanly, and its result words) in place; no new wire op, no client protocol minor or capability (client minors stay at 1.273); lab only (`SyloContext.pageWrites`, set by the edge while a loop mode is in effect), the default mode and production unchanged

**Fitting.** With `pageWrites`, a page written whole has the lines its head cannot hold dropped the way the reader drops them (`fitPage`, beside `pageProblem` in `packages/protocol/src/client/doc-page.ts`: a stat or ask over its limit, a fourth ask, a duplicate, an unknown template or tone, a source with no https address, a title cut to its limit). The page is written, and the result adds one line: "Fitted to the page limits, not refused: ...". A missing title, a head with no closing line, no sections, too many sections or a section title over its limit are still refused. A piece (`--more`, `--append`) and a web page are as they were.

**The result.** "Made #id, version N, size: ready. Say what you made in your words, never its id or where it shows." It names no place for the card, so a reply has none to repeat. Without `pageWrites` the result is as it was.

**One page per title.** A new write (no `--doc`, no `--append`) whose title is that of a Markdown or HTML document the same work made, and that the person has not kept, revises that document: the same id, the next version. `Documents.write` takes `byTitle`; the desk (`ArtifactDesk.#write`) is the one place that decides, from the work's own documents, never the person's others.

**Not in this change.** When the card shows (the card still hangs under the work's next message).
