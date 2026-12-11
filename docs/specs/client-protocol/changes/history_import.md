# A deep import sends the person's dated history and is read day by day

- **PR:** #2351
- **Rules:** 447, 448, 449, 450, 451, 459, 460, 461, 462, 464 and 466 amended in place; capability `history_import` (`CAPS`), no new minor and no new rule number; deep-gated

A deep import is not a bigger paste. The device sends the person's words with the day each was said, and the server reads them in order, one local day at a time, through the same pass the night uses for a conversation (rules 467 to 477), so every fact an import keeps is dated by the message it came from. A paste from another service stays what rules 447 to 466 say, and is read as it always was.

## The body

A **history** is a `source_import` whose members carry `history: true` (a connection that said `history_import` only). Its body is text of lines, each ended by `\n` (the last end may be missing; no line is blank):

- line 1, the header: `{"history":1,"from":"<origin>","messages":N,"conversations":M}` (rule 359's origins; `N` and `M` from 1 to 4000000, `M` at most `N`);
- then `N` lines, one message of the person's each, sorted by `at` ascending, ties in the order of the export: `{"c":<0 to M-1>,"at":<milliseconds since the epoch>,"t":"<the person's words>","r":"<the reply it follows>"}`. `r` is optional. A server that said `history_replies` also takes an optional `a` on a line (`changes/history_replies.md`); one that did not refuses the body for it, as for any other member. Every number is an integer, `c` takes every value from 0 to `M-1` at least once, and no member repeats or is added.

`t` is 1 to 4000 code points with code fences removed and white space folded to single spaces. `r` is the other side's message the person's follows, folded the same way and cut to 200 code points; the night pass shows it as context and never as a source or a quote. A message with no time takes its conversation's, else the previous message's; one with none is dropped by the device. Exact repeats within a conversation are left out. Lines a service keeps about the person (memories, notes) are one more conversation, dated at the time of the export's last message.

The server parses the whole body when the last part comes (rule 452) and turns it away **whole**, never cut and never repaired, with `refused`, when the text is not well formed, the header is not exactly line 1's, a line does not parse or holds other members, a `c` is outside `0` to `M-1`, a time is negative or past the date range, words or a reply are empty or past their limits, `at` goes back, or the count of lines or of conversations is not what the header says. Nothing is made of a refused history: no source, no message, no run.

`MAX_HISTORY_MESSAGES`, `parseHistory`, `buildHistory`, `historyWords`, `historyReply` and `historyEstimate` in `packages/protocol/src/client/history.ts` are the one implementation the app and the server share.

## Limits (rules 448, 449, 451)

Without `history` the paste's limits stand exactly: 1 MiB of UTF-8 and 80 parts, 100 parts in any 60 seconds. With `history: true` a body is at most `MAX_HISTORY_BYTES` (16 MiB of UTF-8, counted by the server on the last part as rule 449 counts a paste) in at most `MAX_HISTORY_PARTS` (1200) parts of at most 16000 code points; `total` is at most 16777216 and `part` and `parts` at most 1200; the server takes 600 parts in any 60 seconds (`HISTORY_PARTS_A_MINUTE`) for one person, all their connections together, and answers `busy` past it. A part of 16000 code points at six bytes each stays under the 131072 bytes of rule 1 with every id at its limit. A `source_import_result`'s `received` is at most 1200. A connection that did not say `history_import` is refused a `source_import` with `history` as `invalid_frame` (rule 4). The other rules of a paste (rules 449 to 452, `opId`s, sending a part again, the 24 hours) hold for a history. A device that sends a history paces its parts within the minute's allowance, as `ChatSession.importPaste` with `history: true` and `window` lets it.

## The source and its progress (rules 359, 459)

The source a history makes is of kind `import` as a paste's is, with `hasBody`. Its words are not read back: a `source_get` with `part` of it is `gone` (rule 462), since the body is megabytes of text for the server's own reading. Its `extraction` gains an optional member `history`, once the server reads it:

- `phase`: `reading` (the days), `merging` (the per-subject tidy), `pages` (the pages are written), `paused` or `done`;
- `from` and `to`: the first and last local day of the history, `YYYY-MM-DD`; `day`, the day reached while reading;
- `messages` and `read`: how many messages the body holds and how many were read;
- `pages`: `{done, of}` while the pages are written; `paused`: `keys`, `provider` or `sparks`, exactly with phase `paused`.

For a history, `chunks` is the number of days with a message plus one and `done` the days read, plus one once the pages are written, so `state` is `done` exactly when `done` equals `chunks` as before and an older client's fraction stays right. `chunks` is at most 40000 and `facts` and `same` at most 20000 (a store holds as many notes, rule 137) when `history` is present; without it a reading keeps rule 459's 200 and 2000. The members hold counts and days and no word of the history (rule 465).

A connection that did not say `history_import` is sent the `extraction` without `history`, with `chunks` and `done` in proportion to 200 (never `done` before the reading is, and `done` exactly when it is) and `facts` and `same` held at 2000. A history that ends short has `state` `stopped` and `cut`: `spend` when the import's own allowance is used up, and the others as rule 459 says. `paused` is not a stop: the reading is `reading` and carries on by itself, when the keys come back, when the provider answers (the server tries again within 30 minutes), or when the week's Sparks renew.

## Carry on

`source_resume { opId, store, source }` is an op as rule 143 says, answered by a `note_result`, from a connection that said `history_import` (`unknown_frame` from one that did not). It is valid only for a history source of the person's whose `extraction` is `stopped` with `cut` `spend`: the server grants it a fresh allowance sized from the messages still to read and carries on from where it stopped, `done`. It is `gone` for a source that is not such a history or whose words are deleted, `stale` for another store marker, and `busy` while another import is being read or when the person's week has no Sparks left. Sent again under the same `opId` it changes nothing more (rule 148).

## Rates

`historyEstimate(messages)` is what a history is expected to cost and take, the one figure the dry-run card shows before Start and the server sizes the import's allowance from: `pages = clamp(round(messages / 90), 1, 400)`, `factsUsd = 0.0002 * messages`, `pagesUsd = 0.06 * pages`, `usd = factsUsd + pagesUsd + 0.02` (the tidy), `minutes = ceil(messages * 0.35 / 60 + pages * 0.1)`.

A connection that did not say `history_import` meets none of this: it is sent no `history` member, is refused `source_resume` and `source_import` with `history`, and a device on it does not offer a deep import.
