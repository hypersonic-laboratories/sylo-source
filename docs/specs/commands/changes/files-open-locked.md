# In lab, `sylo files open-locked` and the Locked folder in `sylo files`

- **PR:** #3293
- **Rules:** amends rules 133 to 139 (`sylo files`) in place; no new rule number; lab only (the catalogue that carries the person's folders, on staging and locally), the default mode and production unchanged
- **Deep-gated:** yes

The person's Locked folder (client protocol change `drive_locked`) is one their devices hold the key to. Your Sylo is told that it exists and nothing else:

- `sylo files list` (no query, no path) and `sylo files folders` (no path) end with one fixed line: `Locked (the person's Locked folder: you can ask to put files in it, and you can't see inside it unless they open it
  for this request)`. It has no count, size, name or date. A search never matches inside it. `sylo files usage` counts its bytes in the total with no line of its own.
- Any path in Locked, `Locked/...` in any case, answers `not_found` with that line from every command that reads a path (`list`, `folders`, `folder --make`, `move --folder`, `move --path`), while it is closed.
- `sylo files move --file ... --path Locked` (also `--folder`, and `sylo files save --doc ... --path Locked`, which keeps the copy at the top first) moves nothing by itself: it sends the person's devices a card written by the
  app (the names and the count are the host's, never the model's words) and prints `Asked them to confirm on their phone. Once they do, it moves into Locked and you can't see it there.` Their fresh check signs the move.
  Only `Locked` itself is a target, never a folder in it.
- `sylo files open-locked` asks their devices to open Locked for this one request, waits up to two minutes with the thread open, and prints the files in it as `list` does, under `Locked/`, or `They didn't open it.`
  A tenth ask of the day is answered `limit_reached` and the next is refused. While it is open, `list`, `read` and `info` reach those files for this request alone; the keys end with the turn, the statement (ten minutes
  at most) or the object's sleep, and a task or routine the turn starts gets none.
- Both the ask and the card are refused (`not_allowed`, before any frame goes out) in work the person's own typed or dictated words in this turn did not start: a routine, a task, a reaction, a greeting, a card's
  outcome, an app's call, a turn that read outside content, in any mode and whatever its gates say.
- A turn that opened Locked is marked `locked_read`: its results are kept in no record and its replies stay in the chat but are left out of the memory sweep, the summaries, the journal and the search index.

The index line costs nothing in the prefix: the actions are read from help pages on demand.
