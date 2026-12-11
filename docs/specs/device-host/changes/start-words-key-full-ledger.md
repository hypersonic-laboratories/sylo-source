# A start whose once-ledger is full still starts

- **Rules:** none taken. No new op, code or capability, and no client protocol minor.
- **Why.** A host that had taken 1,000 keys inside a day (the once-ledger's bound) refused every `code_run` that carried `words-key` as `failed`, for the rest of the day: the start's own
  first-words entry is one key of the thousand, so a long-lived host could stop being able to start a run at all.
- **What.** When the entry for the first words cannot be made (the ledger is full, or cannot be read), the run is started anyway, with no entry: no words were written under a key, the run has
  its own key, and the only loss is that the first user block is not drawn as the person's. A send under a full ledger is refused as before.
- **A full record.** The record of keys also lets go, when it is full and only then, of answered keys older than an hour, oldest first, to take a new one: a key that is only begun, and any key
  inside the hour a retry comes in, is never let go. A record full of keys inside their hour still refuses a new key as before. Without this a host that had sent a thousand times in a day could
  write no words, in a send or a start, until the oldest key was a day old.
- **A key let go is remembered.** When a key is let go, its digest (a hash of the key, no content) is written to `said-released.json` beside `said.json`, before the key goes, and is held until the
  key's own day is out. A `check` of a key the host no longer holds but whose digest it does answers `unconfirmed` (the words may have been written, the host no longer knows), never `not_sent`,
  so the app keeps the row unknown and never offers a fresh send of words that may have gone. The digests are held to 10,000 (a key is let go only to take a new one, and sends are limited far
  below that a day); past it the oldest digest goes, so the set cannot fill and refuse a key. When that file cannot be read or written, no key is let go and the new key is refused as before.
  A host older than this change still reads `said.json` as it was.
