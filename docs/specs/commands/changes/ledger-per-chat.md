# `sylo ledger` reads and names only the rows of its own chat

- **PR:** #2195
- **Rules:** 230 and 231 (amended in place; no new rule number, action or flag, no wire change, no client protocol minor)

`sylo ledger show`, with any of its flags, lists only the rows of the chat of the turn that asked, or of the chat a task ran in. `--id` of a row of another chat answers `No row <id> in this chat's ledger.`, as for a row that is not there, and every id another action names (`--from`, `close --id`, `again --id`, `lane --id` and `--ask`, `hold --after` and `--ask`) is found only in the reader's chat, else `not_found`. The board shows the rows of other chats as one count line and nothing else.
