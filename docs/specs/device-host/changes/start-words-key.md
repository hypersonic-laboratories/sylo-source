# The person's first words of a new session are written under a key, and tagged as theirs

- **PR:** #4275
- **Rules:** none taken. `code_run` gains `words-key` (optional, appended last, a key as `key` is); no new op, code or capability, and no client protocol minor.
- **Why.** A session the device names (`code_run` with `session`) was started with its words in the run's record and in no once-ledger, so the first user block of the transcript could not
  be tagged with the key the device holds for it. The first message therefore landed with no receipt, and a reload lost the receipt of every message.
- **What.** When a start carries `session` and `words-key`, from the person's own turn, the host writes a once-ledger entry before the first line (`key = words-key`, the digest of the words,
  `person: true`, answer Delivered after the start), as it does for typed words. The transcript's first user block is then tagged with the key and drawn as the person's.
- **The key.** The edge makes it: `hex(sha256("remote-send:" + requestId))`, the same function a send's key is, from the device's own frame only (never an argument a caller gave, never the model's
  start). The app's block key for the start is that function of its own key. A shared vector (`packages/protocol/vectors/words-key.json`) holds both ends to it.
- **Older hosts.** A host from before refuses the member it does not know as `invalid_args` with nothing started; the edge sends the same start once more without it and does not send it again on
  that connection. The first words are then drawn as before.
- **Never a permission.** The ledger entry holds a digest, never words. The host still ignores the key for any origin but the person's own turn.
