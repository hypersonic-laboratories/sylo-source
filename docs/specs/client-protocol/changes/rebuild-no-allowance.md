# A rebuild of the pages has no allowance, page cap or cooldown of its own

- **PR:** #pending
- **Rules:** 970 and 971 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A rebuild was held to an allowance of its own (1.00 USD and 120 pages, the money counted for 24 hours from its first call) and could not be asked for again within 20 hours of the last. The account's day over all paid work is the one spend limit, so a rebuild now writes every page it elects (still at most 400), each call going through that day as every call of the article pass does, and a call the day refuses ends the rebuild where it stands, the pages it did not reach left in the queue for the nights. Once a rebuild is over it may be asked for again at once. The server no longer sends `recent` or `spent` in `pages_rebuild_result`; both stay in the wire, so a client still reads them, and no frame or field changes.
