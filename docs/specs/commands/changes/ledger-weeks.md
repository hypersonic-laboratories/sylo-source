# `sylo ledger show --find` and `--id` look through every closed row of the chat

- **PR:** (this PR)
- **Rules:** 230 (amended in place; no new rule number, action or flag, no wire change, no client protocol minor)

`sylo ledger show --find <text>` and `--id <id>` search every closed row of the chat that is still kept (31 days, at most 10,000 rows), not only its newest 200. `show`, `--closed` and `--all` list the chat's 200 newest closed rows as before. A closed row of another chat is never read.
