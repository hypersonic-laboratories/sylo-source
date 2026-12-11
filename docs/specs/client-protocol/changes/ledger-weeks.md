# A chat finds every closed ledger row it keeps, for 31 days

- **PR:** (this PR)
- **Rules:** 1033 and 1034 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

Rule 1034 now says that at most 10,000 closed rows are kept, the oldest first to go (it said 1200); a closed row is still kept 31 days. Rule 1033 gains the read window: each chat's reads of closed rows are cut to that chat's rows by the store itself, so a chat never reads, and is never crowded out by, the closed rows of another chat. The board and `sylo ledger show`, with `--closed` or `--all`, look through the chat's 40 and 200 newest closed rows; `--find` and `--id` look through every closed row the chat keeps. A row that is still stored is therefore found by the same words that file it again (`sylo ledger again --id`). Erasure of a message or a thread still reaches a row however old it is.
