# A Remote request ends when its connection does

- **PR:** #2433
- **Rules:** 844 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)
- **Deep-gated:** yes

A `remote_*` request is answered by its `requestId` on the connection it went out on, or never. A client that sees its connection close before the answer now hears `remote_not_sent` for each such request at once (at most 256 are kept, the oldest forgotten), so whoever waits stops waiting and asks again on the next connection, instead of waiting its whole timeout.

A device waits for an answer longer than your Sylo waits for the computer (the chain is written once, in `remote-budget.ts`), and says a session could not be read only after three reads in a row came to nothing for now (`no_answer`, `failed`, `budget`, `unexpected`, `busy`) or the first of them is 30 seconds old; a definite refusal (`offline`, `not_found`, `outside_folders`, `folder_access`, `unsupported`) is said at once.
