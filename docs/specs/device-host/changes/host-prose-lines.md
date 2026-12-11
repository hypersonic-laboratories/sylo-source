# What the program says and what the person typed keep their lines

- **PR:** #2238
- **Rules:** 45 amended in place (rule 63's session lines too); no new rule number, op or code; no client protocol minor, the wire takes the capability `remote_prose`; deep-gated

Rule 45 said every block of a line was one flat line, which cut what the program said at 800 characters and lost its code blocks, paragraphs and lists.
A block still never holds a line feed or another control character but a tab, but the program's own line breaks in a `says:` block, and the person's in a `you said:` block (a transcript line, rule 63), are written as U+2028 (LINE SEPARATOR), and each of the two texts is at most 8000 code points (it was 800), cut at a break or space with `…`.
Every line break the text had (CR, LF, VT, FF, U+0085, U+2028 and U+2029) becomes one such break, so the text can never end a block and start another; every other control character and every character that reorders what a reader sees (U+202A to U+202E, U+2066 to U+2069, U+200E, U+200F, U+061C, U+FEFF) is dropped.
Indentation stays, trailing space goes, a run of empty lines is one, and none begins or ends the text.
The same one function (`harness::prose`) writes both texts and nothing else writes U+2028, for Claude Code's lines and for Codex's alike, which the host reads in the same words.
Masking (rule 13) is unchanged and still comes after; a kept secret of several lines is also matched with its breaks written as U+2028, and a key, a card number or a code is masked across a break as across a line feed.
`uses`, `tool returned`, `tool failed` and `finished` stay one line at their old limits.
A client turns U+2028 back into a line feed in a `says`/`you said` text only, after it has read the block's prefix, so a break never makes a block (client protocol, capability `remote_prose`).

The edge reads an event of several blocks (`[n] says: ...` and then one unnumbered row for `uses Write: ...`) as lines of the same number, and no longer drops the second block.
