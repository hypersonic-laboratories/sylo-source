# An import's source says how it stands, once

- **PR:** #2607
- **Rules:** none new; capability `import_status` (`CAPS`), no new minor and no new rule number; deep-gated

Every screen that told an import's state or counts (the chat card, the record, the Sources row, Mepedia, the hold label) counted them again from the notes the device held, with its own words, and they drifted from the Journal line and from Sylo's end message. From this capability on the server makes one status for an import, stores it on the import's source, and every screen draws it as it is.

On a connection that said `import_status`:

- A source of kind `import`, in a `source` frame, a listed source of a `sources_page` and the source of a `source_view`, may hold one more optional member, `status`. It is an import's alone. Its members, all fixed copy and numbers the server makes from the import's counts, the person's zone, the origin and the phase, never a word the import held:
  - `phase`: `reading`, `paused`, `stopped`, `failed`, `forgetting`, `brought`, `nothing_new`, `in_forgotten`, `none_kept`, `already_there`, `not_about_you` or `forgotten`.
  - `title`: one line of at most 80 code points ("Imported your ChatGPT history").
  - `line`: the state in one line, at most 160 ("23 new facts", "Reading October 2024", "Forgetting…"). `detail`: the second line, at most 320. `later`: "Forgotten later", at most 40, only on phase `forgotten`.
  - `quiet`: `true` only on phase `forgetting` or `forgotten`; the screen draws the title and `line` and nothing else. A status that is `quiet` holds no `counts`.
  - `counts`: any of `facts`, `again`, `pagesNew`, `pagesUpdated`, `messages`, `read`, `fresh`, `known`, `knownGone`, each 0 to 4000000. `facts` and `again` are told once the import is settled; the others come from its extraction. `pagesNew` and `pagesUpdated` are still read (an older server's frames, a status stored earlier) but a server never sends them: no screen shows a page count, and the first start of an object makes every stored status again without them.
  - `reading`: `began`, the time the reading first began, and `ended`, the time of the end that made it done, stopped or failed (not before `began`); a resumed import keeps its first `began`. A timeline is drawn from these and never from an update time.
  - `carryOn`: `true` only on phase `stopped`.
- Sylo's `message` (from `sylo`), and the same message in a `messages_page`, may hold `source`: the import the message ends. It is ids only; no client finds an import by the message's id.
- A client frame's `source` on a person's message is unchanged, and the server ignores `source` on any client frame it does not define.

A connection that did not say `import_status` is sent a source without `status` and Sylo's message without `source`; the lowering is in `CAP_LOWERINGS`, and a frame the client kept is read back whole (`rereadOwn`). A connection that said it and is talking to a server that does not speak it is sent no status, and draws the neutral state.

A frame that holds `later` off phase `forgotten`, `carryOn` off phase `stopped`, `quiet` off `forgetting` and `forgotten`, `counts` with `quiet`, `reading.ended` before `reading.began`, or a `status` on a source that is not an import is refused by the schema.

The held lists of a client (`SourcesHeld`, `PagesHeld`) never throw into a screen: an ask the frame refuses to name (a source id of another shape, as a resumed run's id is) is told to the screen as refused with code `malformed`, as an op already is.

The types are `ImportStatus` and `importStatusPhases` in `packages/protocol/src/client/frames.ts`.
