# Ghost chat: a side chat your Sylo never saves

- **PR:** #5142
- **Rules:** 1127 to 1134 added; commands rule 37 amended in place (a resumed ghost counts as work with outside words in view); capability `ghost` (`CAPS`), no new minor
- **Deep-gated:** yes (the chat's write path, sealing, push content)

A person can choose, before the first message of a new side chat, to make it a ghost. Nothing said in a ghost is kept by Sylo: the app holds the
transcript it draws, your Sylo's object holds a working copy in memory, and nothing reaches the object's storage, the backend, the search index, memory,
another device, a log or a notification. The edge offers `ghost` only where a loop mode is in effect (lab: staging and local); production never says it
and refuses the frames.

The frames: `ghost_send` (`ghost`, `id`, `text`, `before`, optionally `memory` and `context`), `ghost_sync` (`ghost`, `id`), `ghost_close` (`ghost`), and from the server
`ghost_reply` (`ghost`, `id`, `text`, `final`, optionally `code`) and `ghost_lost` (`ghost`, `id`). A ghost's id and a message's id are 8 to 40
characters of `A-Z a-z 0-9 _ -` the app makes. A reply is told to the connection that spoke in the ghost, whole as it stands, at most every 250 ms, and
once more with `final` true; a reply that could not be made is one `final` frame with a `code` (`unavailable`, `out_of_sparks`, `failed`) and no words.

An object that does not hold the ghost a message names (it was evicted, hibernated or restarted) answers `ghost_lost` when `before`, the number of
messages the app holds ahead of it, is more than 0. The app then sends the same message again with `context`, the visible messages it holds (the newest
80, at most 120000 code points in all, newest last). A ghost made from a re-sent transcript is limited as work with outside words in view (commands spec,
rule 37): the object cannot prove the transcript is what it once said. A transcript is taken only by an object that holds no copy of the ghost: it never
replaces one it holds, and carries no approval, card answer or intent.

A connection that did not say `ghost` is refused the client frames with `unknown_frame` and is never sent the server frames. No frame here is a message:
none enters a thread, is replayed, is told to another connection or is kept. The one durable trace of a ghost turn is the account's spend, which holds
dollars, a count and a category, never words.

`memory` is the person's "Read my memory" choice made when the ghost opened (absent is off, and it is fixed for the ghost): with it off a ghost reads nothing of the person's, no standing lines and no `recall`; with it on it may read, never write. A ghost's only tools are two reads, `recall` (the person's notes, never a sensitive one; only with `memory`) and `web_search`; a write, a send or any other call is answered that it is not in a ghost chat. Only the opening connection, or a later one of the same proven device, may speak in, sync or close a ghost; any other is answered `ghost_lost`. A ghost keeps at most the newest 80 lines and 120000 code points.

The reply's push, when the app is hidden or closed, is the app's fixed line with no words, sender, preview, thread name or mark of a ghost, asked through the notifier with its windows and limits.

**Vectors.** Seven cases are added (`round-trip-ghost-send`, `round-trip-ghost-sync`, `round-trip-ghost-close`, `round-trip-ghost-send-context`, `round-trip-ghost-reply`, `round-trip-ghost-lost`, `round-trip-ghost-reply-no-cap`).
