# A pod app's limits are named when it meets one

- **PR:** #5705
- **Rules:** 26 and 28 amended in place (the pod-app-server and pod-app-calls changes); no new rule number, no new minor, no change to the client protocol's wire.

No limit changes. A `net.fetch` whose answer is JSON longer than the 258048 characters an app is handed (252 KiB), or longer than the 1 MiB the fetch reads, is refused
`fetch_too_large` rather than handed as a cut string; a text answer over it is still handed cut, with `truncated`. Each limit a server function meets is told to it, to the
install's self-test and to Sylo's own work (`sylo <app> <action>`) by a code of its own, thrown with a sentence that names the limit and its number: `fetch_too_large`,
`fetch_minute` and `fetch_day` (60 a minute and 2000 a day, with `retryAfter`), `run_fetches` and `run_calls` (16 fetches and 64 calls a run), `run_time` (30 seconds a run) and
`run_answer` (an answer of 256 KiB, arguments of 64 KiB). A run that ends on such a refusal, or any other refusal of the pod's, that the code did not catch is told by that
refusal's code rather than `failed`; the code is the pod's own, and one an app sets on an error of its own is not taken. A screen's call gets the client protocol's fixed codes
(rule 1088) in their place, as it already did for `no_key`: `too_large`, `rate_limited` or `unavailable`.
