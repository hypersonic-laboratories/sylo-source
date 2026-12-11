# A filing of notes keeps no count or cap of its own

- **PR:** #pending
- **Rules:** 147, 151, 198 and 299 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A filing (an import's `notes_label`, the server's own filing of an import, and your Sylo's own filing of the notes it kept) was held to counts of its own beside the account's day: 0.25 USD or 50 calls a pass, and 150 calls a day for a person's filings together, of which your Sylo's own left the last 50 to imports, with a filing that found none left refused `busy`. The account's day over all paid work is the one spend limit, so a filing now makes every call its lines need, each going through that day as every paid call does, and is never refused `busy` for its calls; `busy` is the minute's ops alone (rule 150). A call the account's day refuses is not sent and ends the filing where it stands: its lines and the rest are `missed`, a filing that filed nothing is refused `label_failed` as before, and your Sylo's own pass leaves the notes it never sent to wait for the next. No frame, field or code changes.

A filing the person stopped (they stopped the import it is for) makes no call after the stop, and one that filed nothing by then is refused `label_failed`, where it was formerly refused `busy`.
