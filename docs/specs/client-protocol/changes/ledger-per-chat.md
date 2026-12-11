# Each chat reads only its own work ledger rows

- **PR:** #2195
- **Rules:** 1033 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

The sentence that made the ledger "one record for the person and not for a thread" is replaced: the ledger is kept for the person, and each chat reads only its own rows. A row belongs to the chat it was filed in (`thread`, none for the main chat). The board that follows each message, `sylo ledger show` with every flag, a task's reads (the chat the task ran in; a run the store does not know reads nothing) and every row id a ledger command names resolve inside the reader's chat alone, and a row of another chat answers as missing. Other chats appear on the board as one line, `Other chats have N open rows; what they say stays in those chats.`, with no id, title or word. Code's own upkeep (closing the asks of an ended task, erasure, `clear`, backfill) stays across chats. No frame or field changes.
