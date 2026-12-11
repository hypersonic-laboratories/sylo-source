# The devices' own diagnostic log

When something goes wrong on a person's phone, the error tracker hears only that an error of some class happened at some site: no words, no
order of events, nothing that says what the person was doing. The thread, the activity log and a run's steps say what your Sylo did, not what
the app did. This log fills that gap without giving us anything to read: each device writes what its app tried and how it went, and sends it to
the person's own Sylo, which keeps it sealed beside their chats. Any full device on the account reads it, as it reads the chats. The person
does, and so does a device they add to look into a problem for them, such as a terminal another person runs, and nobody else. The contract is
the client protocol's rules 809 to 814.

## Where it lives

- **On the device**, in the app's own log (`apps/app/src/core/diagnostics/app-log.ts`): the newest 500 entries, kept across launches in the
  app's own storage, shown on the hidden developer screen. Each entry has a number that only rises, a level, an event from a closed list and
  content-free fields.
- **In the person's Durable Object**, in the `client_logs` table: one record per entry, sealed under the `core` key like the activity log,
  with only its number, time and size in the clear. It is never in the outbox, so the backend never holds a copy, and it goes with the
  account. The object opens it only to answer `client_log_list`.
- **Nowhere else.** No log line, error event, trace or model call holds an entry. The edge logs only how many entries a budget refused or a
  locked store dropped.

## How it travels

- The app sends what it hasn't sent yet, oldest first and 25 to a frame, once the sync is done after it connects, every minute while
  anything is new, soon after an error, and when it goes to the background. It moves its mark past what it handed to the connection, so an
  entry goes at most once: one in flight when the connection drops, or held in memory by a Sylo without keys when its object stops, is lost.
  A diagnostic log can bear that; it never holds anything the person relies on.
- The mark is the account's: a device signed in to another account starts that account's log at its newest entry, so one account's
  entries never reach another's Sylo.
- Any device sends, a browser's companion connection included. Only a full device reads: the log tells which devices the person has.
- The server stamps each entry with the device its connection proved, and with the time it was heard when the device's clock runs ahead.

## The privacy floor

- **Content-free by the field rule** (`packages/diagnostics/src/fields.ts`): a field is a snake_case name and a flag, a finite number or a
  code of at most 64 characters from `[A-Za-z0-9_.:-]`. The protocol's schema refuses anything else, so no sentence fits. The app's events
  come from a closed list and say ids, codes, counts, durations and the names of its own screens: a route's pattern, never its parameters.
- **`detail` is the one exception.** It exists only while the person has turned on Settings > Data controls > "Include error text" on that
  device (off by default). It holds an error's message, with whatever looks like a token, a key, an email address, a one-time code or a long
  run of digits masked first, cut to 500 characters. Turning the switch off strips it from what the device hasn't sent.
- **Sealed end to end, as the chats are.** The backend never sees an entry. The person's object holds the keys only while one of their
  devices has a session open, as it does for everything else of theirs.

## Caps and retention

| What | Limit |
|---|---|
| Kept for | 3 days |
| Entries kept | 2,000, the oldest going first |
| Bytes kept | 1 MiB, the oldest going first |
| One frame | 25 entries; each at most 12 fields and a 500-character `detail` |
| Heard | 600 entries at once and 600 more each hour, over all the person's devices |
| Held while the object has no keys | 100 entries, in memory |

## Reading it

A full device sends `client_log_list` and gets `client_log_page`s, newest first, each entry with its `seq`, `device` and `app` (platform,
version, build, OS and model). The terminal client's `lab export --only logs` writes them to `logs.json` in the export's folder, at mode 0600.
