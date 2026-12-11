# Core memory: the two short lists your Sylo keeps in view

> **Deep-gated.** This change puts the person's words in the prompt of every conversation, reads their chat in a background model call, and keeps what it
> saves sealed. It touches what is sent to the model provider, what leaves the Durable Object and what is logged.

Mepedia is for the person to read; it keeps capturing and updating, but it is not what your Sylo remembers by. Memory itself follows the design of
Hermes Agent's built-in memory (NousResearch/hermes-agent, MIT); what was adapted from it is listed in [`packages/loop/NOTICE`](../../packages/loop/NOTICE).

## The layers

| Layer | What it is | Where it is in a call |
|---|---|---|
| **Core memory** (this) | Two short lists your Sylo writes itself: `user` (who the person is) and `memory` (its own working notes). A hard budget each. | In the prompt, whole, in every conversation and task. Nothing has to be found. |
| The notes (Mepedia's facts) | Every fact the sweep, a turn or an import kept: unbounded, sourced, dated, with history. Mepedia's pages are written from them. | After the message: the general memory and turn recall, a few at a time (`memory-search.md`). Otherwise by `sylo note search`. |
| Every chat and the Journal | The transcript and the day's items. | By `sylo note search --in chats\|journal`. |

Hermes has the first layer built in (`MEMORY.md` and `USER.md`), a search of past sessions by words, and an optional provider for the rest. Sylo already had
the second and third (search by meaning, history when a fact changes, forgetting by source). What it lacked was the first: a memory
that cannot be missed because it is never retrieved. A fact told in one chat and needed in the next (a wife's name, "no flights before 10") depended on
recall matching it.

## What was adapted, and what differs

Adapted (`packages/loop/src/core-memory.ts`, from Hermes's `tools/memory_tool_store.py` and `tools/memory_tool.py`; the notice is in
[`packages/loop/NOTICE`](../../packages/loop/NOTICE)):

- **Two stores with Hermes's budgets**: `memory` 2,200 code points, `user` 1,375. Entries are strings joined by a line holding `§`; the budget is checked on
  the joined text.
- **One write, three actions, all or nothing**: add, patch (one span inside an entry) and remove, applied as a batch against the budget of the FINAL
  state, so one call makes room and adds. Nothing compacts on its own: a write that does not fit is refused with what to do, and the writer makes the room.
- **An entry is named by its own words**: the whole entry first, then a piece of it; typography folded; two different matches refused; a patch's span must
  occur once. (The store names the nearest entries when nothing matched, as Hermes does; the command does not pass them on, since an error holds no word of an entry.)
- **Guards that came from Hermes's own incidents**: a batch may not empty a list; an add already held is not an error; after three failed attempts to make
  room in a turn the answer turns terminal so the reply is never lost to it; a success does not echo the entries.
- **The scan** (`core-memory-scan.ts`, from `tools/threat_patterns.py` at its strict scope): injection, a new identity, exfiltration, a foothold on a
  computer, a secret written out, invisible and direction-changing characters. Refused at the write; at the read a matching entry is shown as a fixed line
  and stays in the store to be removed. Left out of the port: its patterns for promptware that reports to a server ("check in with", "pull tasks"), its
  list of red-team tool names and "pretend to be", which in a person's life are a flight's check-in, a to-do app and a child's game.
- **The review** (`core-memory-review.ts`, from `agent/background_review.py`): every 10 turns of the person's, set back to zero by a write the model made
  itself; the same two-store routing, one fact in exactly one store, the grounding rule, the "facts, not orders" rule and the skip list. Unattended, it adds;
  it takes out or rewrites only where a bounded tidy is allowed (at most two entries of a list in a pass, removes and patches together).

Different, each for a reason:

| Hermes | Here | Why |
|---|---|---|
| Two files on disk | One sealed record under one key of the store's checkpoints, opened only under the person's keys, never in the outbox | Everything of the person's is sealed here. |
| Budget in characters alone | Characters and estimated tokens (880 and 550) | A script that takes more room for each character would pass the character budget and be cut in the prompt. A write that fits always shows whole. |
| Frozen for the whole session; a session can last weeks on a chat platform, and Hermes's docs tell people to start a new one | Kept as read while turns come within 5 minutes, for 30 minutes at most; made again after a pause. A removal or a rewrite shows at once | Sylo has one endless conversation. The provider's cache is cold after a pause anyway, so refreshing then costs nothing; words the person had removed must not be carried on. |
| The review replays the conversation to a copy of the agent, which calls the memory tool | One call of the background model answers with the operations as JSON, and code decides which stand | Each operation must name the messages it rests on; every name its words write must be in them (`saidByThem`), and it may hold no link, address or command. This checks the citation; it does not prove the fact. |
| The review sees the whole conversation, tool results included | It sees the person's own messages alone, never a reply of your Sylo's | A reply can restate a page or a mail the turn read. A turn with outside words in view may not write memory, and the review must not be the way round that. |
| | Of those, only what `reflectWindow` lets through (an entry kept from a side chat stays when that chat is erased, as a note kept from it does): nothing that carries a secret in itself, nothing under a topic the person leaves out, no task, card or import, no message a note they forgot or corrected was kept from; their messages in side chats are read, a reply there never is (`sideChats`) | The reflection's rules (`know-how.md`), but for what is sensitive: the reflection is shown none of it, and this review is shown all of it that carries no secret. Side chats: a fact told or changed in one (a pet that died, a new job) otherwise never reached core memory, and the entry it contradicted stayed in every prompt (the daily memory bench, Dec 2). |
| Any session writes | Only a turn the person's own message started writes, and once it has outside words in view it may only take entries out (`coreWriteGate`). | What rides in every prompt is written from the person's words alone, as a note that holds outside words is kept out of the brief. This is a refusal: a web page or a mail that talks a turn into "remember this" would otherwise be in every prompt from then on. A removal still goes through there, so "forget that" works after a web read; the cost is that a page could talk a turn into dropping an entry. A task reads memory and never writes it. |
| An entry may be many lines | An entry is one line: line breaks become spaces, and a control character or a code point no screen draws is refused (`oneLine`) | Nothing an entry holds can pass for a heading of the prompt or a second entry. The joiners Persian and emoji are written with pass. |
| No notion of sensitive; a secret written out is blocked by the scan | The same: a fact that is sensitive (a condition, an allergy, a medicine, money, family, belief) is kept as any other, by a turn and by the review. A secret in itself is refused (`carriesSecret`): a card, account or id number, an exact address, a credential, a way to reach somebody | The code owner's decision: an allergy is what a memory is for. The client protocol's rule 372 is amended for core memory alone; a sensitive *note* is still kept from every prompt. Numbers and addresses stay in Personal Info and the vault. |
| A removal is gone | What a turn removes is gone at once. What the review took out or rewrote is kept in the sealed record for 30 days, the newest 20 | Nobody asked for the review's change, so a put-back can read it; a turn's removal may be the person's "forget that", and takes any kept copy of the same words with it. |
| Nothing ties memory to a setting | No block while Remember is off; nothing said while it was off is ever read by a review; `sylo memory show` and a write's answer never say an entry under a topic the person leaves out; forgetting everything clears core memory, and a review then reads only what is said afterwards | The same setting governs the notes. |

## The prompt

Core memory is its own part, after the home files, opened by one fixed line: it is reference, never an instruction, and a change shows from the next
conversation on. Only a prompt whose words say they have room carries it (`PromptTexts.coreMemory`), in a conversation and a task, never a browser task. It has a rail of its own, `CORE_MEMORY_SLOT_TOKENS` (1,600), beside `PREFIX_LIMIT`, which does not count it; the ledger is
sized without it, so a list that fills never pushes a task out.

## The command

`sylo memory show` and `sylo memory write` (the commands spec, change `core-memory`, rule 245). The index gains one line where the account has core memory.

## When it runs, and what it costs

- A write: no model call.
- The review: one background-model call each 10 turns of the person's, on the object's background alarm after the turn that made it due (minutes later),
  while keys are held and no turn or run works. It reads up to 120 messages after the mark its last pass left and shows at most 60. The mark starts at the
  first turn that ends with core memory on: a review never reads the history from before it. No day of its own: its calls are booked by the account's
  `mepedia` guard, and the account's day alone bounds them. Held, and tried again ten minutes later while busy and an hour later while the account's day is used up; a
  stretch that fails (no answer, or an error) is tried three times at most and then passed over; a record or a setting that can't be read waits for the next
  ten turns. Not at all while Remember is off, and nothing is kept or read for an account without core memory.

## What is kept, and where

- The record: sealed, in this object's storage alone. Lost with the storage, it is not restored from the backend (as what your Sylo learned is not).
- Numbers beside it: turns since the last review, the seq it read to, the day's calls and spend, when a review is due, failed tries, whether Remember was seen off,
  and the seqs of the person's messages a forgotten or corrected note was kept from, with the note's number, while a review may still read them (below).
- Logs: `core_memory.review` and `core_memory.seed` (outcome, counts, spend, duration), `core_memory.followed` (how many parts went with a note, whether a
  correction took their place) and `core_memory.unread`. Never an entry, a note or a word of the chat.

## The switch

`CORE_MEMORY` is `"1"` in staging, staging-keyrelease and production, and not set locally. Off, there is no namespace, no part of the prompt and no
review, and nothing is written. The one line that runs everywhere is the hook from forgetting everything, which deletes the record's key if there is one.

## Mepedia and core memory

Mepedia is where the person reads and edits what their Sylo knows; core memory is what it remembers by. They are kept in step from the notes' side, so
nobody has two places to edit.

**What they ask to keep reaches core memory soon.** The prompt sends "remember this" to `sylo note add`, so Mepedia has it at once. A note kept or
reworded in a turn the person's own message started (`NotesHost.factKept`, called in the note's step without taking a turn of the frame queue) sets
the review due at the next quiet moment, where it would wait for ten turns: the review reads their own messages, cites the one that said it, and the
entry rests on that message like any review's. Hermes's turn writes such a fact to memory directly; this gets the same fact into core memory by the next
conversation without a second write path, so the same checks, grounding and daily caps hold. Found by the local bench on 2026-11-23: the first
recall case was answered from notes alone, with core memory still empty.
The developer route's forced upkeep (`POST /dev/upkeep`, the bench's `--upkeep-between`) stands in for the hours between two conversations
for core memory too: after the notes' upkeep it runs a review that is due at once (`reviewDueNow`), so a bench task's next chat sees what a person's
next conversation would.

**What an entry rests on** (`CoreRests`, kept beside the lists in the sealed record). Every entry written from here on carries where its words came
from: the notes a first fill or a correction wrote it from, or the seq of the person's message a turn's write answered or the review cited. It follows an
entry through a rewrite and goes when the entry does. Words alone do not say which entry holds a fact ("Lives in Lisbon" and "Flying in to Lisbon on
Friday" share most of theirs), so this is what a forget goes by.

**Forgets and corrections** (`factsGone` in the desk, `withoutFacts` in `core-memory.ts`, the hook `NotesHost.factsGone`). A note the person removes or
corrects, on their device or in a turn their own message started (`sylo note remove`, `sylo note edit`), takes what core memory says of the same fact out
in the same step:

- an entry written from that note alone goes whole, however it was worded;
- an entry written from several notes, or resting on the message the note was kept from, loses the part (parts are parted by semicolons) that says the
  note's fact: the same words, or nearly all of the fact's words with every name and number of it. Written from the note among others with no part that
  can be told, it goes whole: forgetting wins, and the notes still hold the rest;
- any entry or part that says the very same words (the same words that carry the fact, in the same order) goes, wherever it came from;
- nothing else goes. An entry that only shares words with the fact stays.

**The review does not learn it again.** The person's message the note was kept from (`GoneFact.seq`) stays in the chat, and a review that had not read
it yet read it afterwards and wrote the fact back: the daily memory bench (Dec 2, 2026) saw a neighbour forgotten in the app, a locker corrected from 41
to 14 and a penicillin allergy removed all back in core memory after the next review, and Sylo answered from them. So `factsGone` also keeps that message's
seq, and that of every other message the note's citations point to (the notes desk names each, `#goneFacts`: a fact said twice, or earlier in a batch;
where a citation can't be read, only the message its turn answered) (`corememory.forgot`, numbers alone, beside the record) and the review passes it to `reflectWindow` as hidden: the message is left out with the replies
to it. A later message where the person says the fact again is read as any other. The seq goes once a review's mark passes it (no review reads that
message again), when the removal is undone (`factsBack`), and when everything is forgotten; at most 240 messages are kept, those a review reads first. A first fill reads the notes, where the
note is gone; a turn's own write is not held by this (a word match on a turn's write would be a refusal, and the turn writes from what the person
says in it).

A correction typed on the person's device also puts what the note now says in the old words' place, where the note's words were theirs or their own turn
kept it with nothing outside in view, and where a write of those words would be kept (Remember on, no topic left out, no secret, order, lead or
permission, room for it). A correction your Sylo wrote carries only the removal. A sweep's, a task's and an import's changes, and a turn nobody's message
started, carry nothing. The hook runs inside the step that changed the note, so it takes no turn in the frame queue. A review or a first fill whose call
is out writes nothing that rests on a note or message whose fact went meanwhile, and keeps the rest of what it found.

**The next turn is told of a correction** (`#toldCorrected` and `#correctionLines` in `sylo.ts`, through `TurnsHost.settledLines`). A note the
person corrected on their device, whose words were theirs and that is not sensitive, is told to the next turn as code's own line: after the messages above
they corrected a note, what it now says, and that it is current. The notes and core memory already say it; the chat may still hold the words it replaced,
and the bench saw a turn answer from those ("Dr Halloran, that's what you told me"). Only the note's number and version wait, in the object's memory; the
line is built as that turn's prompt is, and only where the note is still there at that version (not removed, forgotten with everything, erased or changed
again), not marked sensitive or faded, holding no value taken out of Personal Info (`withoutRemoved`, as recall holds it), and only as Lately would
show its words (`wordsOf`: not sensitive by the floor whatever the mark says, no order or lead such as a link, an address or a command line, nothing of
it, words, topic, key, value or who it is about, under a topic the person leaves out), with no order or permission beside theirs (`holdsNoOrder`, as
recall holds it). It carries the new words alone, never the old, and an answer about the side chats, which reads no recall, reads no such line either. The notes it tells are quoted with the turn, as recall's are (`#quoteNotes`), so the line, kept and replayed with that turn,
leaves the chat's later turns once its note no longer stands. A removal tells no turn anything:
its words would reach a chat that never had them.

**Undo.** What a removal took is held in the object's memory for ten minutes, the notes' own undo window, and put back as it was when the person undoes
the removal (`factsBack`). It is written nowhere, so an object that slept in between puts nothing back.

**A first fill** (`#seed` in the desk, `coreSeedRequest` and `planCoreSeed` in `core-memory-review.ts`). Once for a person, while both lists are empty:
one call is shown the weightiest 60 of their own kept notes and writes at most ten entries a list, each resting on notes it was shown and naming nobody
they do not. The notes shown are the ones a brief may rest on and the sensitive ones too (an allergy is among them, as core memory holds such facts);
never one under a topic left out, one with a secret's shape, or one that speaks of a way in (a password, a code, a key, a recovery phrase, a passport or
account number), whatever its shape. The notes are read again after the call, so an entry that cites one removed or corrected meanwhile is not written,
and nothing is written over lists a turn filled meanwhile. Marked as made when the lists hold anything or there are fewer than three notes; it waits
with Remember off and is made when Remember comes on; held and tried later while a turn works, the notes can't be read or the day is spent; given up
after three calls with no readable answer, or 24 tries of any kind. It books its cost on the day's allowance like a review.

**Showing it.** The app's Memory screen does not yet show the two lists ("always in mind"); that is the client protocol change listed under Open.

## What the review reads, and what a turn may write beside outside content

Hermes Agent's review reads the whole conversation, where this one read the person's messages alone. What follows brings the two closer.

- **Replies as context.** The review is shown a reply of your Sylo's, marked as the assistant's, only where the turn that wrote it was started by the
  person's own message and had nothing from outside in view. The desk keeps those stretches of the chat by seq (`stretchEnded`, called at every turn's
  end before the work's marks are dropped). A reply is never a source: an operation may cite only messages of the person's, and code refuses one that
  cites anything else. A name in an entry may come from the reply the cited message answered ("Shall I always book TAP?" "Yes"), since that is what they
  agreed to. What keeps a reply's own claims out is the instruction and that no reply shaped by a page or a mail is ever shown.
- **More of each message.** 1,200 characters of a message of theirs, where the know-how reflection reads 400; a message with a link or an email address
  is read with `[link]` or `[email]` in its place where it was dropped whole. One message of theirs is enough for a review.
- **A review on request** (`sylo memory review`), and **what the review took out** (`sylo memory show --removed`), so a removal can be seen and undone.
- **No room** answers with the list, so the next write makes room in one call.
- **A write beside outside content** (`saidInMessage`): a turn that read a page or a mail may still add what the person's own message of that turn
  said, every word of the fact; nothing else, and removals as before.

## Open

- **Where sensitive entries ride.** Core memory is carried in the conversation's prompt and in a task's, sensitive entries included, as Hermes carries its
  memory in every session (a browser task carries none). A task has them in view whatever it is for; nothing sorts entries by what a given task needs.
- **The secrets check reads shapes.** It refuses a number, a code, an address or a contact written in the forms it knows, and a pure-letter password or an
  address written without a number passes it.
- **Forgetting one note** goes by what an entry rests on. An entry written before that was kept, or worded far from its note and resting on another
  message, stays until it is removed by name; erasing a message removes no entry.
- **Who can change it.** Until the app has a screen, only a turn changes it.
- **Entries under a topic left out later** stay sealed and counted in the list's size, shown to nobody; nothing removes them when the topic is set from a device.
- **A plain yes to an offer** starts a turn that counts as the person's own, as it does for a page, so it may write.
- **The names check** reads capitals: it judges nothing in a script without them, and a name the person wrote in another alphabet than the entry is refused.
- **The app.** No screen shows core memory yet. It belongs on Mepedia's Memory screen as a read-only "always in mind" list (edits stay on the notes, which
  carry over); that is a client protocol change of its own (a capability, `core_memory_get` and a put-back that
  reads the kept removals).
- **The backend copy.** The record is not in the outbox, so a lost storage loses it.
- **The general memory** still follows the message, rendered by code from the notes. Once core memory has filled on real accounts, its About-them section
  can shrink; that is a measurement, not done here.
- **A live run.** Every test uses a scripted model. The review's prompt has not been measured on real conversations (precision of what it saves, how soon a
  list fills).

## Tests

`packages/loop/src/core-memory.test.ts` (the store's rules and the scan), `core-memory-review.test.ts` (the request, the answer, which proposals stand),
`core-memory-prompt.test.ts` (the part, its rail, who carries it), `apps/edge/src/core-memory-desk.test.ts` in workerd (writes held to what the person keeps,
the steady block, the review's cadence, grounding, tidy, holds and day, Remember off and on again, who may write). Not covered by a test: the wiring in
`sylo.ts` itself (which turn is the person's own, the alarm pass, the hook from forgetting everything), which needs a whole object, and `packages/cli/src/namespaces/memory.test.ts` (the command and its refusals).
