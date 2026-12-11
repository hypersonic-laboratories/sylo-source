# A Hub tool app keeps its own saved items (`kv`)

- **PR:** #2220
- **Rules:** 15, 17, 18, 19 and 21

Rule 15 adds a seventh use, `kv`, to the uses a manifest may list (`uses` is 0 to 6). Rule 18 adds the app's own saved items: `kv.get`, `kv.set`, `kv.delete` and
`kv.list(prefix)`, bound to the app by the person's Sylo, with keys of 1 to 128 printable code points, JSON values of at most 16384 bytes, 1,000,000 bytes and 1000 keys
for each app, 32 changes in a tool call, 30 committing calls in a minute and 2000 changes in a UTC day, a refusal the app can catch whose message is exactly one of
`too_large`, `drive_full`, `rate_limited` and `unavailable`, and a commit made once, after the call answered, under the app's own lock and only while the app
still stands as the call began. The items are sealed in `core`, in at most 16 records for each app with random ids, and count in the app's `data` in the Drive
(client protocol, rule 780, capability `drive_usage`; no wire changes). Rule 17 says the sandbox's only storage is this host call. Rule 19 says `kv` does not make a
tool a write. Rule 21 says removing an app takes its saved items with it. A reader that does not know `kv` leaves it out of a grant, so the app is held (rule 21).
