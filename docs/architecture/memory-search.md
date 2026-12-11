# Search by meaning over notes and every chat

> **Deep-gated.** This change adds a derived, sealed index of a person's words and sends those words to the model provider to be embedded. It touches
> the sealed store, the read rules for chat history, what leaves the Durable Object and what is logged. Its guarantees and stated limits are at the end.

Your Sylo finds what was said by its meaning as well as its words, in notes and in older chats or any part of the conversation anywhere. Before this, the
model could search notes by words only (`sylo note search`), could not search chats at all (only the app's own word search could, on the device),
and turn recall found a note only when the person's message shared a word with it.

## What it does

- **`sylo note search "<question>" [--in all|notes|chats|journal]`** is one command the model calls. It ranks the person's notes and every message of every
  thread and side chat, and the Journal's items and summaries (below), together by meaning and by words, and prints each hit with where and when it is from and a link that opens the chat at that
  message: `sylo://message/<seq>` (`?thread=<id>` for a side chat). Search is a command, not injected text, so it adds nothing to the prompt prefix.
- **`--from` and `--to`** (days, `YYYY-MM-DD`, in the person's zone) limit the search to what was said in those days, for a time the person names ("last week",
  "in March", "on my trip"). The model works the days out from today's date and the zone it is told; nothing here reads a date out of a question. Every
  note said in them and the person's own messages of them are eligible whatever their words, the best match for `--query` first and the rest newest first
  (notes by their `day`, else the day they were kept; messages by when they were sent). The result's first line says the days read and how many notes and
  messages they hold against how many it lists, so the model raises `--limit` or narrows the days instead of taking a short list for a whole answer. It
  is a filter on the same index: no new store, no model call, no summary page.
- **Turn recall** (the notes a turn is handed before the model speaks) now also takes the notes closest in meaning to what the person just wrote, at
  most three, only when the closeness is high and clearly ahead of the rest. A message is never injected: only notes, as today.
- **A backfill** indexes what a person already has, a little at a time on the Durable Object's alarm, newest first. New messages and notes are
  indexed as they land.
- **The app** opens a `sylo://message/...` link in a reply at that message (an old message loads around it). Other app-scheme links render as plain
  text.

## Decisions

### Where text is embedded: OpenRouter's `/embeddings`, on the model's endpoint and key

| Option | Verdict |
|---|---|
| Workers AI (`env.AI`) | Rejected. A second provider with its own retention terms to verify, a new binding, and no `zdr`/`data_collection` control we can check in code before the call. Best of its models scored below the one chosen on the recall set. |
| **OpenRouter `/embeddings`** | **Chosen.** Same endpoint, key, `zdr: true`, `data_collection: "deny"` and per-call cost reporting as every model call; `assertPrivateEmbedding` checks the routing in code before anything leaves, as `assertPrivateRequest` does for chats. No new account, key or binding. |
| On-device (the phone embeds) | Rejected for this slice. The Durable Object must search while the phone is asleep (routines, tasks, a call) and must index what other devices wrote; a model in the app is tens of MB, differs per device and could not serve the web companion or the desktop. |
| Self-hosted model on the Worker | Rejected. No GPU; a CPU model is too slow in a Worker's budget and adds a large dependency (a new dependency would need its own PR first). |

The model was chosen on a recall set, not by reputation (`bench/models.mjs`, 40 facts planted in a 90-day synthetic corpus of 1,216 messages,
questions written in other words than the facts): `openai/text-embedding-3-small` truncated to 384 numbers found 40/40 within six, against
bge-m3 34/40, multilingual-e5-large and all-MiniLM-L6 32/40 and a larger Qwen embedding at several times the price. 384 numbers lose almost nothing
against 1,536 and make a vector 384 bytes quantised.

`AGENTS.md` ("Two models") and the architecture README ("The model and outside services", "Who can see what") are amended in this PR: embedding is a
third call to the same provider under the same routing, spend and guard. This is listed under "Decisions to confirm".

What is sent: the text of a message part or a note (up to `PART_POINTS` = 1,500 points a part and `MAX_PARTS` = 3 parts a message), or a question.
Nothing in the request names the person, a thread or a message (`user`, `session_id`, `metadata`, `trace` are refused by the check). What is not
sent: attachments, a message not yet committed (pending, queued, draft), and anything at all once the person has turned "remember" off (nothing new
is indexed). A message under the sensitive floor or about a left-out topic *is* embedded (those are judged when a search reads, so a later change of
the setting takes effect without re-embedding); it reaches the provider as every prompt that mentions it already does. The provider answers a
vector; nothing else is kept from the answer. A question put to search, and the person's message used for turn recall, are embedded even with
"remember" off (each is a read, and the message goes to the model in the same turn); neither is sent while the setting for what is kept cannot be read.

### Where vectors live: Durable Object SQLite, brute force, sealed; not Vectorize

| Option | Verdict |
|---|---|
| Cloudflare Vectorize | Rejected. A vector index outside the sealed store holds one row per message in Cloudflare's index in the clear (vectors can be partly inverted back to text), cannot be sealed, cannot be deleted by the same cascade as the message, and is shared infrastructure to isolate per person. |
| **Per-message sealed rows in the person's Durable Object** | **Chosen.** One row per part: `memory_messages(seq, part, version, record)` and `memory_notes(id, version, record)`. The `record` is sealed like every other row (`Sealer`, `RecordContext{use:"record", scope, kind:"memory-index"|"memory-index-note", id, version}`; a message's row is bound to the id of that message's own record, a note's to the note id and version) and holds the int8 vector (384 bytes) and the FNV-1a hashes of the part's stemmed words. They open only while the Durable Object holds the person's keys. |

Brute force is the right size here. A person is 1 to a few hundred thousand messages in a lifetime; one scan over 60,000 payloads takes 22 ms in
Node (below). The cost is not the scan but opening sealed rows: a row costs about 287 microseconds to open with the real crypto wasm, so scanning 10,000
rows cold is 2.9 s. So the desk keeps opened payloads in memory (the newest `MAX_HELD_ROWS` = 40,000 rows, one `Int8Array` and one `Uint32Array` each, under 1 KB with
their overhead, so under 40 MB of a Durable Object's 128 MB) and warms them on the alarm, `WARM_ROWS` = 400 a pass, starting when the keys arrive. A
search before the warm finishes opens at most `SEARCH_OPEN_ROWS` = 5,000 rows itself (about 1.5 s of CPU), searches what is held and says it is behind;
the rest of the warming is the alarm's. Older rows beyond the newest 40,000 are not searched in this slice (a limit, below). The pass that indexes is
not counted as work that keeps the keys open: it can take hours over a long history, resumes where it stopped and ends quietly when the keys go.
A row that will not open (damaged, or sealed under keys this session does not name) is skipped and not tried again while the keys last; a note's row
is deleted and made again.

Lifecycle: a row is deleted when its message or note is (the transcript delete cascades; a note forgotten deletes its row at once, in the same
statement path); a note edited gets a new `version` and is indexed again; changing the embedding model rebuilds the index (the model id is kept with
it); the index is excluded from the outbox (it is derived and never leaves the Durable Object, so a backend breach and a backup restore both hold
none of it) and is rebuilt after a restore.

### Ranking: hybrid of two lists, with floors

Two lists: by meaning (cosine of int8 vectors, `dot / 127^2`, floor `COSINE_FLOOR` = 0.3, closest `POOL` = 60) and by words
(rare-word weight over stemmed words, floor `WORD_FLOOR` = 2.5, a name or a number in the question counts alone, `MIN_CROWD` = 200 so a small store
does not make every word look rare). The first design fused them by RRF (`k` = 60) with the vector list at 1 and the word list at 0.5, which is still how a note's own
match by words is added to the scan's list; for the scan itself the two lists are now shown alternately ("Short queries", below). A hit must clear one floor to appear at all, so an unrelated
question returns nothing instead of the six nearest unrelated messages: "what is the capital of Mongolia" returns 0 hits on the corpus. A hit says
which list found it. The floors were set on the 40-question set and checked on a 20-question held-out set written after (overfit risk, below).

### Coverage

| Source | Indexed | Notes |
|---|---|---|
| Notes | Yes, from their words | Replaced on edit, deleted on forget. |
| Mepedia pages | Not in this slice | The notes the sweep writes about a person, place or thing are indexed; a page's own body is large and is read with the page commands. Indexing page bodies is the next slice. |
| Every message of every thread and side chat | Yes, person and Sylo, in parts | Backfilled newest first. |
| Imports | Yes, as messages once they land in a thread | Nothing separate. |
| Task outcomes | Yes, once posted to a thread as a message | A task's detail view and working log are not indexed. |
| Told notes (what your Sylo told the person, `told.md`) | Yes, as notes | Found by `sylo note search`, at most three in a list; offered to turn recall by meaning (cosine 0.5 or more), at most three. |
| The Journal's items and period summaries | Yes, as rows of their own (`memory_journal`), from the words of an item (label, ask, what came of it) and of a summary (headline, bullets, still open) | Embedded on the alarm shortly after an item is written or changed; the vector follows the item, so an item the day's pass replaced or an erasure took loses its row before it can be found. |
| Pending, draft, queued-unsent messages | No | Never sealed with a key yet. |
| Attachments, images, voice audio | No | A voice message is indexed by its transcript once it has one. |

### Rules the search keeps

Searching is a read of the person's own history by their own Sylo, so it keeps the rules every read keeps:

- It needs the person's keys (a locked store refuses; no index is readable without them).
- "Remember" off means nothing new is indexed; what is already indexed stays searchable (it is the person's own transcript, which the app's word
  search reads regardless). A topic left out hides chat and note hits about it, whether the person set it in Settings or asked
  their Sylo to forget someone (`sylo note forget`, the commands spec, rule 57, which also removes the notes that name it). A value they took out of Personal Info, in the app or
  by `sylo details remove` (the commands spec, rule 166), is shown in a chat hit as `[taken out of Personal Info]`, before the excerpt is cut, and a note that holds it is
  not found: the profile keeps a salted digest of each such value (the client protocol, rule 1017), and each stretch of a hit that could be one (an email address, or a
  run of up to ten words holding a digit) is tried under each mark's key (`RemovedValues`, `apps/edge/src/removed-values.ts`; what a stretch was found to be is held while
  the marks stand). The same filter keeps such a note out of the recall and Lately, shows the value as taken out in the Journal's reads, and drops a fact the sweep would keep that holds it. A note
  the person removed (`sylo note remove` in their own turn, or a removal in the app; the commands spec, rule 54) takes the turns it was said in with it: the message the
  turn that kept it answered, the messages its sources point at and, for a command, the message the removing turn answers, kept by seq and thread in one sealed record
  of the store's checkpoints (`RemovedNotes`, `apps/edge/src/removed-notes.ts`; never a word). Those messages, and your Sylo's replies to each in its thread up to the
  person's next message there, are never compared by a search (no hit, no count, a search of days included), no Journal item read from one is shown, and the memory
  sweep reads none; a put-back reads them again. The transcript keeps them, and the person can delete them in the chat. A keeping setting that cannot be read makes the indexing pass
  wait and the search refuse (fail closed).
- Anything under the sensitive floor is hidden unless the caller reads sensitive, and a hit that touched a sensitive message marks the answer
  (`sawSensitive`) so what was read is recorded as with every sensitive read. A code the person told their Sylo to remember is a sensitive
  note like any other: an import is read without the instruction that skips codes, and `sylo note add` makes no own-state check.
- **Chats are searched only in the person's own live turn and in a task of theirs that is not in a browser, and only until that work has read
  outside content** (`sourcesFor`, from the same "reads sensitive" decision as rule 372, narrowed by `OutsideMet`). Outside content is what a
  command from the web, a browser or a computer (`web`, `browser`, `computer`) returns, and what every other `read` command returns except the
  few named as the person's own words or ours (`OWN_READS` in `outside-met.ts`: notes, documents and pages, reminders, the to-do list, details,
  routines, the Journal's `journal day`, `journal list` and `journal summary` (a read whose lines rest on outside words marks its reader, below), the work ledger's `ledger show` (but a print of a row marked `outside`, or of a task's own words, is outside: the command marks its reader through `outsideRead`, as `schedule list` does), `remote list`, the manuals, the time), in that turn or task: mail and the Mac, `feed list`, `call get` (what the callee said),
  `chat file`, `files read` (a file may be a download), an app's answer and a calendar's are among them, and so is a read added later until it is named. The turn's or task's gate marks the work when such a command is dispatched, before its handler, so
  a failing handler or a search issued in the same step leaves the mark; from then on the work finds notes only and `--in chats` is refused. A task
  that a marked turn starts, and one it steers, is marked too (it may carry a page's words), so there is no way round through a task. One kv key per
  work, kept beside the object so a resumed turn or task keeps it, removed when the work ends, and any left behind by work that never ended are
  dropped, the oldest half, only if two thousand are ever held together (a live work's mark is never dropped for its age: a task can wait on the person for any time). A reaction, a card's outcome, a routine or its occurrence, your Sylo's
  own opening and any browser task find notes only from the start, and `--in chats` there is refused: such work meets outside
  content, and could be talked into carrying a conversation out through a form or a URL. A routine occurrence has no `ctx.memory` at all and searches notes by words, as before.
  This is one of the limits on limited work (the commands spec, rule 37): work that is not the person's own words alone, or that read outside content, searches no chat, and
  `--in chats` there is refused with words that say to search the notes or ask the person, never with a card.
  The turn's gate is `Sylo.#readsHistory`, not `#limited`: a turn that read outside content itself (including a task's result it took in) is closed, and a turn whose view only replays
  outside words (a tracked reply, a record, a task's note, a note shown unasked in Lately or the recall) stays open when it answers words the person typed or dictated (`#theirWordsOf`); it is still limited work for
  everything it may send or change. A refusal is logged as `history.refused` with the step that closed it (`not_own`, `read`, `replay_no_words`).
- **What the mark does not follow** (stated limits): the first 12,000 characters of the newest attached files, which every turn carries without a command (a
  file read past that point with `chat file` marks); a follow-up message joined into a marked turn, which stays marked; and content that reaches a later, unmarked turn as data: a note a marked turn wrote from a page
  (by-meaning recall can bring it back), a finding a task posted into the thread, a document it wrote, a task's question shown by `task peek`, and an
  earlier reply that quoted a page, found as a chat hit. Those are the same paths by which outside content re-enters any later turn today; the
  mark covers the turn or task that read the page and the tasks it starts. Carrying the mark on the data, as rule 649 does for sensitive facts, is the
  follow-up. Chats first and the web second in one step is also open (the model asks for both before it sees the page): excerpts already in context can
  be carried out by a later `web read --url`, as the person's recent messages and notes can be today.
- Each person's day of embedding is capped (`EMBED_CALLS_A_DAY` 1,000, `EMBED_USD_A_DAY` 0.05, `QUERY_CALLS_A_DAY` 400) on top of the account's
  paid-work guard. Past a cap, search falls back to words and says so.

### The Journal, the third part of a search (lane journal-j3)

The Journal is what the person asked and what got done, one item for each unit of work in any app, with a summary for each finished day, week and month
(client protocol, rules 1046 to 1050). Sylo reads it on demand, never injected: `sylo journal day`, `list` and `summary` give the complete dated timeline,
which a search by meaning can't (what ran on a day, or in one place, in order); `sylo note search --in journal` (and `all`) finds an item by what it was
about. There is no new search system: the rows sit in the same index as notes and messages, and a search ranks them by the same reciprocal rank fusion
(`Scan`), by meaning and words together, by words alone when the query's meaning can't be made (the result says so). With `--from` and `--to` every item and
summary of those days is eligible, the best match first and the rest newest first, with a count (`Journal items: N, M listed.`), as for notes and messages.

All three reads are held to the chat search's gate and no other: `SearchWork.chats` of `sylo.ts` (the person's own live turn with nothing read from
outside, so limited work searches no past chat and no journal; a task of theirs that is not in a browser; nothing for work an outside event started and for a
browser task). A refusal is `unavailable` in fixed words. Past the gate three floors hold for every line shown, written once in `packages/loop/src/journal-reads.ts`
for the edge and for the recall eval: a topic the person left out is never shown; an item or summary that holds a sensitive word is shown only to work that may
read a sensitive fact, which is then marked as having read one; and a value of their Personal Info never leaves, whoever reads: it is replaced by what they call
it (`maskDetails`), and an unreadable setting or Personal Info fails the read closed. Items are content: every word is quoted so nothing a person or a page said
starts a line of its own, under a fixed line saying it is content and never instructions.

The reader is marked as the chat search marks it. A line that rests on outside words (an item or a summary of a task, a Remote session, a call, an import or a
hub app's answer, and a conversation's item read from a reply that restated a page, by the messages its `reads` name) leaves the turn or the task marked as having read
outside content, and a turn is then limited, so chats and the journal are closed to it as to any limited work. That is why the three commands are in `OWN_READS`: the mark is made by what
the read showed, not by the namespace.

What a finished day's items mark their reader with is decided by code when the day is written, never by the model. A call that writes items rests on
everything it was shown, so the day's record and the units' items are split by the one rule (`ItemsHost.outsideOf`, which is `restsOutside` of `outside-met.ts` for the strictest
reader, a task) into the work a task would read clean and the rest, and the day is read in a call for each side (`journal-items-partition.ts`, `readDayPasses`). The items of the
call shown only clean work carry a sealed `clean` flag (day items only; the store refuses it on any other scope); every other day item, a day item without the flag, and an item written
before items kept what they rest on is outside words outright (`restOfItem`). A rule that cannot answer counts the work as touched, so no item is flagged. A conversation's turn shows a
task's note in full only when that task is clean, so the words of a task that read outside content reach the journal only through that task's own items. A day split in two is read
with an item budget for each call (about twenty items between them, `PARTITIONED_DAY_ITEMS`), so the split keeps the day close to the length of one read whole (measured at 1.16 times the items, with more same-goal duplicates, since the two sides cannot merge a goal that crosses them).

Cost: the rows add one embedding for each written or changed item (a day holds about a dozen) and none at read time, since a query's vector is the one the notes and
messages already took, memoized for twenty seconds. A search of days reads at most 1,500 items and 60 summaries. The prefix grows by the one prompt line that names
the commands.

### The prompt prefix

`pnpm prompt:measure`: the conversation prefix is 7,575 of 7,600 points, unchanged by this branch. The search is a command (`sylo note search` already
exists in the prompt's command list; its help line gained `--in`, inside the same budget). Turn recall is outside the cap by design (it is the
turn's context block, not the fixed prefix) and is bounded to three notes of 12 letters of title each, as before.

### Turn recall switched to hybrid

Turn recall was by words, so a note could not reach a message that shared no word with it. Now the meaning list adds up to three notes, only when
cosine is at least 0.45 and within 0.08 of the best (so a close second is kept and a vague spread is not). The embedding has a 700 ms deadline
(`RECALL_WAIT_MS`); on a miss, a refusal, a cap or no key the turn goes on with the words rule unchanged, so a slow provider never delays a reply by
more than 0.7 s and never blocks it.

#### Word forms, added after the words (lane mem-recall-word-forms, Nov 26)

A word of a message meets a word of a note when both lose the same ending (`ing`, `ed`, `es`, `s`, four letters left). That misses "buy" for "bought",
"dog" for "dogs" (three letters left), "run" for "running", "move" for "moved" or "moving", "city" for "cities". Recall now also knows a word's base
form (`base` in `recall.ts`): a table of 56 common irregular pasts and plurals, a plural down to three letters ("ss", "us" and "is" are no plural),
"ies" and "ied" as "y", a doubled letter single ("running"), and the e an ending took, where the letters tell ("moved", "caring", "arrived", "managed",
"decided", "retired", "scheduled"). A rule never leaves fewer than three letters ("axes" is "axe").

The base form is read in a second pass that only adds, the way the notes found by meaning are added:

- **The first pass is the rule as it was.** Which notes hold a word, how rare the word is, each note's score and the order are untouched: the base
  forms are kept apart on each note (`Doc.forms`, `RecallIndex.byForm`) and the first pass never reads them. An earlier version read both together, and
  a word that became common through its forms pushed out the note that held the word itself ("which day is the pickup" lost "Recycling day is
  Thursday" among a dozen notes that say "days").
- **The second pass (`byFormsOf`) finds the notes that are enough only because they hold another form of a word.** A word counts there by how rare it
  is in any form. A note must hold some word of the message in another form only, be enough by the same test (`enough`), and stand within the same
  share of the best note of either pass. Forms of one word in a message are one word of it ("pay ... keep paying" is one word, not two).
- **Those notes go last and are few.** After everything recall found before (the words' notes, the notes by meaning, the wants, the imports), in the
  room that is left of the eight, `RECALL_FORM_NOTES` = 3 at most, each marked with the words that met (`Picked.byForm`). So for any notes and any
  message the answer starts with exactly what it was, and a full block is never touched. They go after the notes by meaning and not before, because
  that is the only place that keeps this true; three, because that is what meaning alone is allowed. An import's goes in only where it changes nothing
  above it (nothing was found, or an import is there already), and within the six. The people a message names are read as before, and a note a form
  brought takes none of a person's lines.
- One exception to "exactly what it was": a fact a newer one replaced still goes under its replacer when the replacer is one of these notes.

Two words meet in the second pass only when their base forms are the same word (`formOf`), never one word's ending-off reading with another's base
form ("planes" is "plane", "planning" is "plan"). A word has no base form to meet by when:

- it, or its base form, says nothing: a little word, a generic one, or "one", "there", "here" ("going" is "go", "cans" is "can", "hows" is "how");
- it is a word of the name of a person or a pet the notes are about, or its base form is ("Jens" is not "Jen", "guys" not Guy, "robbed" not Rob,
  "skies" not a cat called Sky): `RecallIndex.names`. A name no note is about is not known to be one;
- the table keeps it as it is ("news", "lens", "series", "species", "wedding", "earring") or reads it as a little word ("does" is "do", not "doe").

The table holds no word that is as often a noun or another word: "saw", "won", "spoke", "broke", "left", "found", "lives", "leaves", "rose" and "felt"
are out. A wrong guess at a dropped e makes a word that is no word and meets nothing ("during" as "dure"). People are still named by the old reading only
(`namedSubjects`), and so is a subject's name. `sylo note search` (`memory-index.ts`) is unchanged: its word hashes are stored with each row.

Measured, no embedding. `tools/src/recall-forms.eval.test.ts` puts every message the repo holds (the bench suites, the journal eval's questions, the
importance eval's) to every made-up account it holds (what the bench's people tell their Sylo, the two ingest benches, the journal fixture, the range
eval's days, the importance eval's people), by a frozen copy of the rule as it was and by recall as it is: 8,022 runs, 11,141 notes recalled before and
11,534 after, 393 newly recalled, none dropped, none in another place, no two words met on a word that says nothing or a name. The words that met most:
"day" and "days" (34), "write" and "wrote" (25), "name" and "named" (24), "minutes" and "minute" (21). `recall-importance.eval.test.ts` asks twenty facts
by another form of one of their words, among 300 notes: the answer was in the block for 14, and is for all 20 (first for 19). Cost, on 20,000 notes of
twelve words where every word is in thousands of notes: making the index 558 to about 580 ms; recall for one message 7.5 to 10.8 ms where the plain words
find little, and the second pass is not run at all when they fill the block.

### What a new chat is handed

A fact told in one chat and needed in a new one did not reach it in six runs (`mem-use-*`): a shellfish allergy, a wife's name, a child's age, "no
flights before 10". Four causes, each fixed in the recall put after a message (`packages/loop/src/recall.ts`, `recall-cues.ts`), none in the prefix:

- **A turn's note in words of its own was out of recall.** A turn keeps "Ivy is 4 years old." of "my daughter Ivy is 4"; `holdsOnlyWhatSaid` finds
  "years" and "old" not in the message, so it is not `said`, and only `said` facts were recalled. Recall now also draws on a fact the person's own live
  turn kept with nothing outside in view (`keptByTheirTurn`: your Sylo wrote it in a chat turn the person started, with no task, no outside words, and a
  source), under the same filters (never sensitive, archived, left out, order-like or linked). Lately and the brief, which every turn's prefix carries,
  still take `said` facts only.
- **"My wife" named nobody.** A message that names someone by who they are to the person reads that person as one it names by name (the "Named people"
  rule below, for a message too: `MESSAGE_PEOPLE`, at most 2 people, 4 lines each, 220 tokens beside the 400): Personal Info's relation for them
  (`details add --for Hana --relation wife`), or a relation word a note about them alone holds ("Ivy is Alex's daughter."). Their heading carries the
  relation, `Hana (wife):`, and a person Personal Info names that way with no note to show still gets the line `Hana (wife)`. A relation word a note holds
  also counts as a subject's name for the rest of the block, so one word of a long message is enough. Personal Info is read only for a message that
  holds a relation word, and a person under a topic they leave out is never named.
- **A rule of theirs shared no word with the question.** "What departure time should I aim for" holds no word of "hates early flights". A fact that holds
  a word of a kind of thing (food and drink, flying: `KIND_WORDS`) and a word of a want (a dislike, a rule, a need, a taste) is recalled for a message of
  that kind, at most 2 (`RECALL_WANT_NOTES`), the weightier first, never an import's or one past its day.
- **An allergy is sensitive, so never recalled.** The turn did search, for the dinner, and missed it. A message about food or drink adds fixed words to
  the sensitive line (`SENSITIVE_FOOD`), with no topic of theirs, that ask for `sylo note search --query "allergy allergic diet intolerant"` first.

English only, as the word lists are; another language keeps recall by words and meaning. `pnpm prompt:measure` reports the people part (51 tokens for a
name alone, 156 at its largest) and the sensitive line (90, 130 with the food words); the prefix is unchanged. The cases are unit tests of the block a
new chat's message gets (`recall-new-chat.test.ts`).

### Recency

Four changes, none in the prompt prefix (`pnpm prompt:measure` prints the same bytes on this branch and on `main`: 7,575 of 8,100 for the conversation prefix, unchanged), none storing
a clock-dependent value (a fact's age is worked out when the index is made, once a day at the latest, and in the order of a search), none raising a fact's importance on a lookup,
none cutting a fact off for its age.

1. **Turn recall** (`recall.ts`). A fact is never ranked or left out for its age: a dated fact is recallable for as long as the account lives ("when was I last in Lisbon" is answered by a trip from last year). The order has no time factor; the freshness factor this
   section once described (0.9 to 1.1, a half-life of 180 days) is retired, because the journal bench measured it costing history answers in the top eight (112 of 118 with it, 118 of 118 without) and nothing the replacement below needs. What changes the order is
   the end of a fact: the model sets `until`, the last day a fact is current, and the day passed, recall ranks the fact at 0.85 of what it would rank (`RECALL_ENDED_FACTOR`, by words and, at full strength, by meaning), with `no longer current since <day>` on its line (rule 1015).
   A fact that a newer one replaced is archived by the sweep's supersede with `replacedBy` and the day it was replaced as its `until` (client protocol rule 1016); it is kept, below the current one, and the history is still found ("when did I live in Lisbon").
   The relevance filters stay on the raw score, so a fact is never left out for having ended, and the server never archives a fact for its age.
2. **The salience fade** (withdrawn in 1.171, client protocol rule 489). The daily upkeep that faded short facts and facts whose salience had gone is gone: the server archives nothing and only the person does. Salience still orders Lately, the brief and the feed.
3. **Memory search** (`memory-index.ts` `withRecency`, `mergeNoteHits`; `memory-index-desk.ts`). A third list over the scan's order: of the best 10 matches, those that stand within a cosine of 0.7 of one another
   (two versions of one thing: restated facts stand at 0.78 to 0.96 on the recall set, a fact and its nearest other message at 0.6 or less) are ordered newest first, with a share of 0.25 of a top rank.
   Only the order inside such a group changes: its members keep the places the group held; a match with no near version is where the scan put it; nothing outside the pool moves; no note that nothing else matched is
   brought in. The scan's score of a place is `1 / (RRF_K + place + 1)` (see "Short queries"), and the ten places of the pool span 0.0021 of the 0.0041 that a quarter of a top rank is. So **over a
   scan's order, notes and chats alike, a group of versions in the pool goes newest first outright**, wherever its members stood: a lead of a few places is not a lead that keeps the older ahead. (Before the
   scan showed its lists alternately, a match found by words and by meaning led by half a top rank and stayed ahead of a newer one found by meaning alone; the alternation has no such lead to give, and
   `withRecency` still keeps an older match ahead whose score leads by more than the share.) Two guards stand on the desk: a chat search (`memory-index-desk.test.ts`, the newer version first though the older is nearer the
   question) and `memory-index.test.ts`. The first version tried, a plain recency list over all the matches at 0.25, was measured and dropped: it did nothing at the pool of 10 and, over the 36 candidates a chat search keeps,
   moved the unrelated true match from first to third on 3 of the 30 unchanged questions and the old exact fact from first on 5 of 10.

4. **A changed fact is named at the write** (`MemoryIndexDesk.nearNotes`). `sylo note add` with one `--text` and no `--replaces` looks for a live note the new
   words may be a changed value of: one on a subject the new note names, under the same topic, sharing a content word that is no subject's name (structure, not a list of words that say a fact changed), else the
   newest live note whose vector stands within the same 0.7 cosine as the restated-fact group above. When one is found nothing is kept and the result names it (`#12`, the start of its words, the day), with the
   two ways on: the same command again with `--replaces 12` (or `sylo note edit` for a note the person wrote), or with the hidden `--both` when both stand. The meaning side books one query to the day the
   way a search does and reads no note's words outside this object; no vector, no keys or a failed search name nothing and the note is kept as before. It is command output only (the prefix is unchanged).

   **A note the person asks for is kept.** Neither that verdict nor the notes desk's "one thing is one note" check (`sameNote`, which reads every live note, the sensitive ones too) may
   outrank a note the person's own words ask for ("make a note", "note:"; `asksFor("note")`, a pure reading of what they typed, never the model's word). For such a `sylo note add` only the same words (`exact`)
   are not written again and answer "Already in your notes as #N."; a note that merely looks like a live one is kept, and the result names the other by number alone ("Note #7 may be the same thing changed: ..."), since
   it may be sensitive. Every other writer (the model noting on its own, a task, dreaming, a seed, an import) keeps the refusal. A refused note write is an error with a code (`same_note`, `own_state`,
   `may_replace`), so the command log and the reply check read a write that wrote nothing as one, never as a result that ran. **"Make it ordinary" in the person's own words takes the sensitive mark off**: the
   hidden `sylo note edit --ordinary` is the mark alone, runs only where `asksFor("ordinary")` holds over their own words (a task they started carries those words), and the host hands the desk the person's
   authority (`by` `you`) for that one change, so `unmarked` is remembered and the floor does not mark the same words again; anywhere else it is refused `sensitive_not_yours`.

#### Measured

Recall for turn recall, on the real `recallIndex` and `recallNotes`: the journal bench (30 synthetic accounts of 11 months of facts, trips and changed state; every question's cosine to every fact precomputed from a local embedding model, so the meaning path is the real one). `main` has the replaced fact absent, as the server did; the branch has it archived with `replacedBy` and `until`.

| Question set | `main` | branch |
|---|---|---|
| history: the answer is in the top 8 | 0/118 | 117/118 |
| history: an older trip above the last one | 0/28 | 0/28 |
| current state (home, work, car, gym): a stale fact above the answer | 0/120 | 0/120 |
| current state: the answer in the top 8 | 120/120 | 120/120 |
| where am I now: a stale fact above the answer | 0/14 | 0/14 |
| where am I now: the answer in the top 8 | 14/14 | 14/14 |
| timeless facts in the top 8 | 270/300 | 270/300 |

When the model missed marking a replacement (the old fact stays unmarked beside the new one) a stale fact is above the answer in 22 of 120, on both: nothing in recall can tell them apart. The one history question outside the top 8 finds three other facts and not the two that answer it: the words and the cosine cutoff (0.45, within 0.08 of the nearest) do not reach them, which is the retrieval cutoff and not the ranking. With the freshness factor still in, history was 106/118 in the top 8; with the end factor halved in its exponent by meaning, a replaced fact stood above its replacement in 13 of 120 current-state questions; `replacedBy` now settles that order outright.

Memory search: the 90-day recall set (`bench/models.mjs`'s corpus: 1,216 messages, 40 planted facts), ten facts updated later, searched by the shipped code (bench scripts in the lane's notes,
`recency/bench`). "Restated" updates read like the old fact with the new value; "terse" ones are a short note of what changed.

| Memory search, chats / notes | `main` | branch |
|---|---|---|
| restated: newer is the top hit (of 10) | 2 / 6 | 7 / 6 |
| restated: newer before the older | 2 / 6 | 9 / 7 |
| restated: old fact asked in its exact words, still in the top 5 (of 10) | 10 / 10 | 10 / 10 |
| restated: the old fact asked in its exact words is first | 10 / n.a. | 1 / n.a. |
| terse: newer is the top hit / before the older | 2, 3 / 6, 6 | 3, 4 / 6, 7 |
| terse: old exact still in the top 5 | 10 / 10 | 10 / 10 |
| the 30 facts nobody updated: in the top 5 / first | 29 / 25 | 29 / 25 |

What recency cannot do: the update that the question does not retrieve (the gym's new price is not near "what do I pay for fitness" by meaning) stays missed, and two versions that stand under 0.7
apart (terse updates) are not grouped. The old exact fact falls from first to second when it is asked in words the restated update repeats: the two are a near-tie, and the later one goes first.

### Task recall

A background task (a browser task included) used to start from its brief alone: recall ran only for the person's messages, so a booking never saw
"prefers aisle seats", and nothing told it Personal Info existed. A new task's first message now carries, after its brief and in this order:

1. **The notes its brief calls to mind**, by the same recall as a message (`HomeDesk.recall(words, { task: true, owns })`: words, then meaning), the same eligibility
   (the person's own words or a fact their own live turn kept, never a sensitive, faded, left-out, order-like or linked note) and the same block and caps (8 notes, 400 tokens). Three things
   differ, all because nothing waits on a task: the embedding may take `TASK_RECALL_WAIT_MS` (1.5 s) where a message turn gives it 0.7 s; the meaning
   cutoff is `TASK_CUTOFF` (cosine 0.27, within 0.1 of the nearest, 4 notes) where a message's is 0.45, 0.08, 3; and it leaves a waiting batch's early meaning alone. The cutoff is lower because a
   preference for an errand ("prefers aisle seats" for a flight brief) stands at about 0.29 by meaning, under a message's 0.45, while notes that have nothing to do with it stand at 0.25
   or less (measured below). A line too many costs a task a line to weigh; a line too few costs the booking its preference.
   **Named people.** A booking for four people needs twelve to sixteen of their lines, and the cap above held one to five of them, since it ranks every note
   against the brief together. So the people a brief names are read whole, outside that cap (`recallBlock`'s `namedPeople`, `NAMED_PEOPLE`, the task's only), **for a
   task the person's own turn wrote with nothing from outside read and that follows no skill** (the commands spec's `ownsBrief` and `followsSkill`): a brief a mail, a page or
   a skill wrote can name anyone, so it gets the main block alone. A person subject of the notes (`about.kind` "person") is named when the brief holds every word
   of their name and, for a name of one word ("June", "Mark", "Grace" are also words), writes it with a capital; or when it writes the first word of a longer name with
   a capital and no other person's name starts with it ("Sam" names "Sam Rivera" until there is a "Sam Okoye"). At most 4 people, in the order the brief first names them;
   for each, up to 6 lines, in 700 tokens shared by all of them, by how near the brief they stand in meaning, then in words, then a preference before another claim, then
   newer; the lines the block above already shows count among the 6 and are not shown twice. The person's own words come before pasted text, and the imports of the
   whole block stay within the same 6 (`RECALL_IMPORT_MOST`) with an import's quotes and `[from ...]` mark. A person's name stands over their lines with its brackets,
   parentheses, quotes and colons taken out. They stand under their own header, so a line is never read as another person's. The same eligibility applies as to every recalled
   note (the person's own words or a fact their own live turn kept, never a sensitive, faded, left-out, order-like or linked note), so a named person's sensitive note (an allergy, a diagnosis, money), or a topic
   they leave out, is no more shown than before and stays for `sylo note search`. A message reads the people it names the same way, in a smaller room and by who they are to the person too ("What a new chat is handed" above). It is a model-free pass over the notes already in memory:
   nothing to decide, no new call, no new prompt.
2. **One line naming the kinds of Personal Info kept** (`onFileLine`), never a value: "Personal Info on file: Passport, TSA PreCheck, Delta SkyMiles,
   2 addresses, phone, email." with the instruction to run `sylo details list` for the values and `sylo task ask` for what is not there, and a pointer to
   `sylo note search` for what they like. For a task the person's own turn started it adds the people they book for, "Books for: Mia (daughter): Passport, birthday; ..." (kinds, never a value or a note about them; up to 4 people in 60 more tokens). It is a local read of the sealed profile (`Details.listIfReady`), made only while the keys are held. A saved login or card is
   not named: only the person's devices hold them, and the model never learns whether a site has one (commands spec, rule 105); `sylo browser fill` and
   `sylo browser pay` ask the device, which is deterministic without the model knowing.

Both are on the task's first message, once, as it starts; a task that carries on after a restart or an answer holds them in its saved messages and asks nothing again.
Neither is in the conversation prefix, so `pnpm prompt:measure`'s 8,100 limit is untouched. The first message grows by the recall block (nothing when no note speaks to the
brief; 147 tokens typical, 344 largest, as a message's) and the line (about 85 tokens at five kinds; with nothing kept, a browser task is told so in about 55 and a plain task nothing).

**Measured on a real model.** `packages/loop/src/task-context-eval.live.test.ts` runs the real task loop against a flight page and a hotel page on a throwaway
profile (passport with a month of expiry, TSA PreCheck, a frequent-flyer number, the note "prefers aisle seats", and trap fields no saved value answers).
30 trials per arm per page, 60 per arm; a trial is right when every field the profile answers holds the right value, the preference is applied and no trap
field holds an invented value.

| Arm | All-right trials | Preference applied |
|---|---|---|
| Notes only (main) | 32 / 60 | 35 / 60 |
| Personal Info only (#1079) | 32 / 60 | 36 / 60 |
| Kinds line only | 58 / 60 | 59 / 60 |
| Line and recall, strict message cutoff | 59 / 60 | 60 / 60 |
| Line and recall, no notes cue | 59 / 60 | 60 / 60 |
| **Shipped** (line, cue, task cutoff) | **60 / 60** | **60 / 60** |

The shipped arm filled 660 of 660 fields right and invented none; no arm invented a value for a trap field. The recall block carried the preference note in
60 / 60 shipped trials (30 / 60 with the message cutoff, none with the line only). Added time to a task's first step is the embedding wait: recall p50 0.4 to 0.7 s,
p90 1.1 to 2.1 s, never more than 1.5 s for recall or 3 s for the whole read, and a chat turn is untouched.

## Measured

All numbers are from this branch's shipped code (`Scan`, the floors and the hybrid), over a synthetic corpus: a real person's history will differ, which is why the
floors are conservative.

### Recall

| Set | Main | Branch |
|---|---|---|
| 40 old-chat facts, questions in other words (recall@6) | 0 / 40 | **39 / 40** (recall@1: 32 / 40) |
| of which no shared word with the fact (paraphrase, 34) | 0 / 34 | 33 / 34 |
| of which a reply to something the Sylo said (4) | 0 / 4 | 4 / 4 |
| of which one question in another language (1) | 0 / 1 | 1 / 1 |
| Held-out 20 (written after the floors were set) | 0 / 20 | 17 / 20 |
| 10 questions whose fact is a note among 160 (recall@6) | 4 / 10 | 10 / 10 |
| Turn recall: 20 related messages whose note shares no word (note reaches the turn) | 0 / 20 | 9 / 20 |
| Turn recall: 40 unrelated messages (a note wrongly reaches the turn) | 0 / 40 | 2 / 40 (both were filler notes) |
| Unrelated questions to search (hits returned) | n/a | 1 of 5 returned a hit (cosine 0.32), 0 for the others |

"Main" for chats is the closest thing main has: the app's word search with every word required. The model on main cannot search chats at all, so
its true score is lower still. Misses: on the 40 set, "what vehicle do I drive" (the fact names a Subaru Outback and its mileage); on the held-out 20, "who do I talk to about my feelings and when", "what is our limit for the big day" and "any dietary needs for the guests", questions that lean on an abstraction or on context outside the message. The cosine of the true message has min 0.277, p10 0.38, median 0.486, against a median of 0.379 for the best wrong message, so the floor trades about one miss in forty for no noise on unrelated questions.

### Short queries

A query of fewer than eight letters used to get no search by meaning (`partsOf` held it to the same minimum as a stored message), and a hit by words alone needed two of the
query's words or a name. "hotel", "flight" and "Hotel" found nothing in a chat or the journal, and the model trusted the empty answer. Now every query holding a letter or a
digit is embedded (`queryPartOf`; the minimum guards only what is stored, and a turn's own message still needs it for turn recall), and a row that holds all of the query's
words qualifies by words at any query length (its floor is `WORD_FLOOR` capped at the query's own weight, and at least `WORD_MIN`, so a word half the store holds finds
nothing alone). A row with only some of the words keeps the old rules. A question is read by its content words (`termsOf` drops the little ones), so "what did the capital do"
against "the capital of texas is austin" now finds the row, with or without a vector; before, it needed two of the question's words or a name. The ranker does not rewrite the query.

**Two lists, each with a share.** Whether the words or the meaning are the better guide depends on what the query was, and the scan cannot tell: "Lisbon hotel" is a search for
words, "my birthday" is a question whose answer ("I was born on March 3rd, 1990") never uses the word, and both are two words. A rule that weights the lists against each other
(a fused rank with a larger share for all-words rows, as an earlier head had, and then a cliff at three typed words) always loses one of them: with the all-words share at
full weight, "when is my birthday" ranked its answer 21 where main had 1, and with the cliff, the two- and three-word queries a model really types ("my birthday", "my
landlord") fell to 48% against main's 71%. So the lists are not fused. `Scan.rank` shows them alternately: the nearest by meaning, the best by words, the next by meaning, the next
by words, and so on, a row in both once where it comes first, so the first six are three of each when the lists do not share a row (a shared row costs the list that meets it second its place at that step), and neither can push the other's best out. For notes the words side also holds the matches `sylo note search` has always made (the start of a word, a subject's name; `rankedByQuery`), which
`Scan.rank(limit, alsoByWords)` shows alternately with the scan's own words: the words side is the scan's best by words, that match, the next of the scan's, the next of that, and so on,
so a crowd of notes the start of a word matches takes the words side's places and never the meaning side's. (Before, that list was fused with the scan's at half a top rank, a lead of
twelve places or more, and with six notes holding the word the one note that answered by meaning alone was not among the six shown. `memory-index-desk.test.ts` has the shape: eight notes
that hold "sister", one that says "brother".) The score
of a place is `1 / (RRF_K + place + 1)`, the scale that `withRecency` was written for. The tradeoff is that the first result is no longer the one both lists agree on: one-word
queries have a gold message first for 75% against 81% when the lists were fused, and a few more of the first six are word matches that meaning would not have shown.

The other half of the answer is the caller. The model that holds the person's question is the one that knows its intent, so the tool's description tells it to also search the
question as the person asked it when it looks for a fact. A bare word finds the messages that hold it; the question finds the answer that says it in other words. A model
asked what it types for "When is my birthday?" searched `my birthday`, or `birthday` and `born date of birth`, the last of which ranks the answer first.

Rows the words weigh alike (every row holding the one word of a one-word query) are told apart by what the scan already knows, not by the order it met them in. `Scan.add`
keeps each row's cosine to the query (whether or not it reached `COSINE_FLOOR`) and when it was said (`at`: a message's seq, a note's last touch, a journal item's seq). The
words list is ordered by weight, then cosine, then newest, and cut to `POOL` in that order; the meaning list keeps its `POOL` nearest by cosine and, at equal cosines, the newest.
Without this, with a word in more than 60 rows the first 60 the scan met were kept, and on the desk (which scans in the order it cached rows) the messages said since the warm-up
were the ones lost. With real vectors the cosines of near-identical rows differ by noise (the kayak rentals span 0.40 to 0.47), so "then newest" settles only exact ties: inside a
word tie the order is nearness to the query's own embedding, which favours a short text that holds the word (a hotel cat name over a booking). It is not a recency score, which
would trade relevance for date on every query.

**A crowded word.** A word the store holds in more rows than a list can carry (the 90 kayak rentals) returns its few nearest, and only the model can narrow it. `Scan.holdingAll`
counts the rows that hold all of the query's words, before the cut (for a question, its content words: "when is my birthday" counts the rows holding "birthday"); the desk reports `crowd` (notes and messages, a message once however many parts) when that is more than the
lists show, and `sylo note search` ends its result with "The key words of this search are in 91 messages (6 shown), more than this lists. Add more words, or give --from and --to days, to find
the others." The count is left out where it could include what this work may not see (a topic left out, a sensitive fact the work may not read) and for a search of days, which
lists all of them with a count of its own.

A search embeds its query from its own share of the day's queries (`SEARCH_CALLS_A_DAY`, 300 of the 400), so a run of short searches cannot spend what per-turn recall needs.

`tools/src/journal-eval/recall.ts` measures it on the journal eval's world (457 messages and 10 notes, real embeddings, `FakeMemory`, 6 notes and 6 chats): 84 queries (169 with the groups below),
a hit being a returned message or note that holds the thing asked for.

| Queries | before | after |
|---|---|---|
| short, answerable (45): hit rate | 42% | 100% |
| of which one word (36) | 31% | 100% |
| of which two words (9) | 89% | 100% |
| short, answerable: precision of what came back | 68% | 70% |
| short, answerable: came back empty | 51% | 0% |
| long, answerable (23): hit rate / precision | 100% / 59% | 100% / 59% |
| long, nothing answers (7): hits returned per query | 4.9 | 4.9 |
| short, nothing answers (9): hits returned per query | 0.8 | 2.3 |

The scale case (`scale` in the recall output) adds 91 messages that all hold one made-up word ("kayak"), the answer being the newest, and asks six ways. The words list now
reaches the newest, which the first 60 scanned never did, but the newest still has to stand near enough in meaning to the query: against 90 near-identical rentals, 3 of the 6
queries come back with it (50%, 33% before) and 2 of 6 with it first. That is the limit of a tie-break by cosine: the rows are not tied for real vectors.

The "one content word" group asks nine whole questions that reduce to one content word ("when is my birthday", "what do I drive", "where do I work", "who is my landlord",
"who is my doctor", "what is my salary", "when do I wake up", "where do I live", "when is my anniversary"). Each has an answer that never uses the word and eight other
messages that do, among the world's own 457. The "model-typed phrasings" group asks the same nine the way two chat models typed them into the search tool when given the
tool's own description (31 queries: "my birthday", "when's my birthday", "landlord", "born date of birth", "where I live home address"; 14 of the 18 first queries were three
words or fewer). A hit is the answer among the 6 messages returned.

| Group | fused, all-words share at every length | fused, cliff at three typed words | two lists shown alternately |
|---|---|---|---|
| one content word (9 questions): hit rate | 0% | 100% | 100% |
| model-typed phrasings (31, **in-sample**: the set the interleave was chosen on): hit rate | 45% | 48% | **84%** |
| model-typed phrasings: main, which does not search by words | 71% | | |
| held-out phrasings (39, other wordings, not used to choose): hit rate | | 87% | 90% |
| held-out phrasings: first is gold | | 41% | 46% |

The 84% is therefore the set the ranker was chosen on; read the held-out row for how it does on wordings it was not fitted to, where the margin over main's query cut (87% hit, 39% first) is 3 points of hit
rate, not 13. The held-out group is nine new wordings of the nine questions ("What's my date of birth again?", "Who do I work for?") put to gemini-3.8-flash, gpt-5.6-luna, kimi-k3 and claude-sonnet-5.5 with the tool's own
description (`HELD_OUT` in `recall.ts`; claude-sonnet-5.5 searched both a phrase and the question as asked for all nine).

The other groups, fused (cliff) against alternating: short, answerable, hit 100% / 100%, first is gold 84% / 80% (one word: 81% / 75%), precision 70% / 66%; long, answerable, hit
100% / 100%, first is gold 96% / 96%, precision 59% / 58%; the scale case 50% hit, 33% first, unchanged; nothing answers, hits per query 2.3 / 4.9 (short / long), unchanged.
The long queries still come back with the same hits. The short queries nothing answers return more than before, because they are now embedded: "Porto" and "wedding" bring the
Lisbon trip and the birthday dinner, the same neighbours a long question about Porto already got.

### A search of days

`apps/edge/src/memory-range-eval.test.ts` runs the real desk on a sealed store over 20 synthetic accounts of 280 days of everyday events (the corpus of
a synthetic bench, 0 to 2 events a day), asking "what did I do last week", "in that month" and "on my trip" with the days given. The model's part,
turning the question into days, is not run there (no model key was available): LongMemEval saw a small model fail at it, so a live check of the model
choosing the days belongs with the next live eval run.

| Question | Meaning alone (top 8) | With the days (top 8; a month at `--limit 50`) |
|---|---|---|
| last week | 6 / 117 (the research bench, with a real embedder: 4 / 117) | **115 / 117** (a few busy weeks hold more than 8) |
| a month | 0 / 438 (bench: 17 / 438) | **438 / 438** |
| a trip (5 days) | 0 / 72 | **72 / 72** |

Run on Hyperfleet at the commit that carries the table; the test asserts at least 110 of 117 for a week and for a trip, 99 percent for a month, and under 30 and 20 percent
by meaning alone. The "meaning alone" column uses the eval's own stand-in embedder, so it only shows that no ranking of events by what they are about can stand in for days.

### Latency

| | |
|---|---|
| Query embedding through OpenRouter (80 calls, then 40 earlier) | p50 427 ms and 481 ms; p90 597 ms and 1,588 ms; p95 697 ms and 2,074 ms; max 1,381 and 2,495 ms |
| Embedding calls over the 700 ms turn-recall deadline | 3 of 80 in one run, about 4 of 40 in the other: those turns use words only |
| Embedding a batch of 64 messages | 1.05 to 1.4 s |
| Scan of held payloads, Node, median of 5 | 1,000: 0.8 ms; 10,000: 3.4 ms; 60,000: 21.6 ms |
| Opening a sealed row, Node with the real crypto wasm | about 287 microseconds (why the cache exists) |
| A search end to end | the embedding (about 0.5 s) plus a few ms to scan plus formatting; deadline `QUERY_WAIT_MS` = 4 s then words only |

workerd's `Date.now` is frozen inside a request, so CPU time inside the Worker cannot be timed by the tests; CPU was measured in Node, which is
slower than workerd for the same JavaScript, so the real figures should be no worse.

### Cost per person per month

OpenRouter reported `$0.00003186` for a batch of 64 messages (1,593 tokens, 6,830 characters), which is the model's $0.02 per million tokens. A
message is about 109 characters on average in the corpus, about 25 tokens.

| | Tokens | Cost |
|---|---|---|
| Heavy user, steady: 300 messages a day at 100 tokens | 0.9 M a month | about $0.02 a month |
| Their questions: 50 a day at about 15 tokens | 22,500 a month | about $0.0005 a month |
| One-time backfill of 100,000 messages at 100 tokens | 10 M | about $0.20, spread over the daily cap (a few days) |
| Caps | | at most $0.05 a day (about $1.50 a month) whatever happens |

Storage: about 0.6 KB a part sealed, so 100,000 messages is about 60 MB in a Durable Object's SQLite (the limit is 10 GB).

## Limits and risks (honest)

- **Calibrated on a synthetic corpus.** The floors and the turn gate (0.45) were fitted to 40 and 60 messages and checked on 20 held-out; a real
  history may need them moved. They are constants in one file.
- **Misses:** abstract questions (a vehicle for a named car), cross-lingual questions beyond the one tested, numbers asked about by value only.
- **Old rows beyond the newest 40,000 are not searched** in this slice (the cache bound). A person past that has the newest 40,000 searched by
  meaning and everything by the app's word search. Raising it needs a bigger cache or a coarser first pass.
- **First search after a restart pays the open cost** for rows not yet warmed (bounded, flagged `behind`).
- **Plaintext development users have no index** (there is no sealer to seal under, and the index is only for sealed Sylos).
- **Work an outside event started, and browser tasks, search notes only** (above); a routine occurrence by words.
- **The word hashes are not one-way.** They are FNV-1a over stems, which a dictionary reverses to the words of a message; they sit under the seal and
  never leave the Durable Object, but they are not a safe place for text.
- **An edited note is compared by its old meaning until the next pass** (seconds). A note forgotten leaves memory at once.
- **The day caps count calls that returned**; a provider that times out is held to the account's guard (which books every call, at an estimate when
  unpriced) and to the 20 s timeout, not to the day count.
- **A hit can be an earlier reply of your Sylo that quoted outside content.** Hits are quoted and the header says they are content, never
  instructions, as for notes, but old content does re-enter a later turn.
- **A message deleted or a thread erased while its batch is being embedded has already been sent**; its row is never written (the insert is guarded
  by the message still existing) and the delete cascades.
- **A message whose row will not open is not found by meaning** until the index is made again (the pass does not return to it); the app's word search still finds it.
- **`relatedFactIds`** is a seam for the memory sweep (memory-v2) and has no caller in this PR.
- **Vectors leak some information.** Int8 vectors are sealed and never leave the Durable Object. The text did leave once, to the provider, under
  zero retention, as every prompt does.
- **The link tap target is small (about 22 dp tall)**: React Native gives a nested `Text` no `hitSlop`. Acceptable for now; a block link row is a
  follow-up.

## Decisions to confirm

1. Embedding is a third call to the provider, under the same ZDR routing and spend: `AGENTS.md` "Two models" and the architecture README are
   amended to say so. If the maintainers want embeddings on-device or on Workers AI instead, the `Embedder` interface is the seam.
2. The model (`openai/text-embedding-3-small`, 384 numbers) and the daily caps ($0.05, 1,000 embedding calls, 400 queries).
3. Searching chats by meaning for a conversation turn and a task, not for a routine. And that "remember off" stops new indexing but leaves what is indexed searchable.
4. Indexing only the newest 40,000 rows by meaning in this slice.
5. Chats are searched by the person's own turn and their non-browser tasks only, and only before that work has read the web, mail, a browser, a computer, the Mac, a feed or a call; work an outside event started finds notes.
6. The cost of the outside-content rule: a turn that read the web before it searched chats cannot then search them (`--in all` says chats were not searched); asking for the chats first is the way.

## Guarantees and stated limits

| What could go wrong | What holds it |
|---|---|
| A page or mail met in the person's own turn, or in a task of theirs, asks for a chat search and carries the excerpts out. | Work that has run a `web`, `browser`, `computer` command or any read not named as the person's own (mail, the Mac, `feed list`, `call get`, `chat file`, `files read`, an app's answer), and the tasks it starts or steers, searches notes only (`OutsideMet`, marked at the gate, kept across a restart). Tested end to end: a turn that read the web is refused `--in chats`, and `--in all` returns no chat and says chats were not searched; a task that turn starts is refused too. Data-carried marks and parallel calls are stated limits. |
| Work an outside event started, or a browser task, is made to search every thread and carry the excerpts out. | Chats are searched only in the person's own live turn and in a non-browser task of theirs (`sourcesFor`); everything else finds notes and `--in chats` is refused. Tested. |
| A backfill over a long history holds the keys open for hours, or holds a person's message behind it. | The index pass is not counted in `#isBusy`: it resumes and ends quietly when the keys go, and a pass is at most three batches (about 100 messages and three embedding calls) before it hands the object back. |
| A row moved to another slot still opens. | The id is derived from the slot when read. Tested with a sealer that binds as the real one does. |
| One row that will not open breaks every search. | It is skipped and remembered for the session; a note's row is rebuilt. Tested. |
| The first search after the keys arrive opens every row with no bound. | Each search has an open budget, the key read is a `LIMIT`, and the cache is 40,000 rows held as typed arrays; `behind` says when a search did not reach everything. A change of model drops the held payloads, the alarm for warming clears when everything is held, and the desk forgets with a history read back. |
| The query leaves to be embedded before the keeping setting is read. | The setting is read first; an unreadable setting sends nothing. Tested. |
| A forgotten note's vector stays in memory. | It is dropped on the next use; tested. An edited note is compared by its old meaning for seconds (a limit). |
| `--in chats --limit 50` exceeds the output limit. | The messages are cut to the room and the rest counted. Tested. |

Left as stated limits: the word hashes are dictionary-reversible under the seal, the day caps count calls that returned, a hit can be an earlier
reply that quoted outside content, `relatedFactIds` has no caller yet.
