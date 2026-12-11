# A forgotten import stays as a record that says so

- **PR:** #2529
- **Rules:** none new; capability `import_forgotten` (`CAPS`), no new minor and no new rule number; not deep-gated (the wire only)

Forgetting everything from an import (rule 367) removed the source record, so every reader of that import found no source and spoke for itself: one screen said it was a paste, another that nothing in it was about the person. From this capability on, forgetting an import keeps its record as a tombstone that says so, and a repeat says how many of the messages it did not read again were in an import since forgotten.

On a connection that said `import_forgotten`:

- A source's `state` may be `forgotten`. It is an import's alone. `deletedAt` is when it was forgotten and is present exactly when the state is `deleted` or `forgotten`; a forgotten source has `facts` 0 and no `hasBody`. It keeps its `kind`, `from`, `at`, `version` and its `extraction` (numbers only: no word of the import is kept), so a device still knows which way it came in.
- `extraction.history` may hold one more optional member, `knownGone`: how many of the `known` messages were in an import since forgotten, 1 to `known`. A history that has none gone has no member. Counts only, never a word of the history (rule 465).

A forgotten import is listed on no Sources screen: a device that wants the record asks for it by its id with `source_get`, and the answer is a `source_view` whose source is `forgotten` and has no body.

A connection that did not say `import_forgotten` never receives a forgotten source and reads `history` without `knownGone`:

- a `sources_page` leaves it out of the page;
- a `source_view` of it is `{ code: "gone" }`, as for a source no one keeps (rule 365);
- a `source` frame of it is the same source with `state` `deleted`, `facts` 0, `deletedAt` as it was, and no `hasBody` and no `extraction`, a shape every client since minor 29 reads (a `source` frame has no form for "removed": that is a `sources` frame, which the server's own telling sends, rule 367);
- `knownGone` is dropped from every `extraction.history`; a connection that did not say `import_known` loses it with `known` and `knownAt`.

Every lowered frame still parses. The schema refuses `knownGone` of 0, past `known` or without `known`, and a `forgotten` source that is not an import, holds a fact or has no `deletedAt`.

The words an import carries on every screen come from one function, `importStatus` in `packages/loop/src/import-status.ts` (`@sylo/loop/import-status`), which changes no frame: it reads a source, its `extraction` and the number of facts the notes hold, and returns the title and the state line, so the app and the server cannot word an import two ways.

The types are `SourceState`, `HistoryProgress` and `ListedSource` in `packages/protocol/src/client/frames.ts`, lowered by `CAP_LOWERINGS`.
