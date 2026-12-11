# A pod app's media, search, notes and reminders, a POST, and what it costs and keeps is its own (lab only)

- **PR:** #3174
- **Rules:** 24 amended in place; no new rule number, no wire change. Deep-gated.

24 gains, in the same order of checks, these methods. Each of `ai.image`, `ai.video` (with `ai.job`), `ai.see`, `ai.transcribe`, `ai.embed`, `web.search` and `web.news` is its own capability that the person
grants (rule 25) and the bundle standard's rule 12 names. Each reaches its paid service only through the metered layer in `apps/edge/src/model/`, handed a guard that books the call with the account's Sparks
under the app's record id (so it shows under the app in Sparks usage, rule 18), asks the account's day first, and takes one of the app's own day caps first, which holds in every loop mode (pictures 20, clips 3,
looks 100, transcriptions 50, embeddings 200, searches 100, news 100); a call the account refuses is given back. Every word an app sends out passes the masker. A picture and a clip are kept as files of the
app (`ai.video` answers a job at once, `ai.job` answers `running`, `done` with the file, or `failed` with a fixed word, to the app that started it); `ai.see` and `ai.transcribe` read only the app's own files
(a picture of at most 5 MiB; an audio file the voice messages' formats cover); `ai.transcribe` always applies the person's custom words and takes up to 50 of the app's own; `ai.embed` takes up to 32 texts.
`memory.search` and `memory.facts` read the person's notes through the one search the person's own turns use, never the sensitive ones, at most 20; `memory.propose` is a card the person keeps or drops
(5 a day); `remind` sets a reminder in the person's time zone (10 a day, within a year). `net.fetch` also takes `method: "POST"`, up to 8 headers (never `host`, `cookie`, `content-length`, `user-agent`,
`origin`, `referer`, `connection`, a `proxy-`, `x-forwarded-`, `cf-` or `sec-` header) and a body of at most 64 KiB; a redirect of a POST is refused, not repeated as a GET. An app's sealed bytes are a line of
its own in the Drive's storage beside what its saved items and files keep.
