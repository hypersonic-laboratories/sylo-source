# What your Sylo told you (told notes)

> **Deep-gated.** This adds a kind of note written from the assistant's side of a conversation (your Sylo's own replies, and the other assistant's answers a
> deep import now carries), sends those replies to the model provider to be read, and adds a member to the deep import's body, with the
> protocol change `history_replies`. Every account today.

A person asks "what was that restaurant you suggested?" all the time. Before this, nothing of what an assistant said was kept as a note: the night pass reads
the person's words only (rules 467 to 477), core memory may cite only the person's messages, and a deep import sent the person's words with only the first 200
code points of the reply before each, as context. Your Sylo's own replies were findable only by a chat search the model had to think of making, and an
import's other side not at all. LongMemEval's "what the assistant said" questions scored 3 of 56.

## What a told note is

A note (`Note`, `packages/loop/src/store.ts`) with `told` set to one of five kinds (`TOLD_KINDS`, `packages/loop/src/told.ts`):

| Kind | Holds |
|---|---|
| `suggested` | a named thing suggested for the person: a place, a product, a book, a site, a person to see |
| `link` | a web address given, kept as scheme, host and path (the query and the fragment can carry tokens, and are dropped) |
| `number` | a figure given or worked out, also inside advice: a price, a ratio, a dose, a count, a phone number, a date |
| `list` | a list made for the person, every entry in order, numbered, with the few words that tell each apart (at most 20 entries, 900 code points) |
| `plan` | a plan the person agreed to |

Each is one line (300 code points, a list 900), starts with what was done ("Suggested ...", "Gave ...", "Listed ..."), is dated by the person's message the
reply answers (`day`), and cites its source: the reply's message for your Sylo's own, the import for an import's, with the reply's own words as the quote.
Explanations, general knowledge, creative writing, code and anything about the person are not kept: that is the night pass's job, and a told note never is.

## Where it lives: as a note, so every rule a note keeps holds

Not a store of its own. A note is sealed per record in the person's Durable Object and reaches the backend as ciphertext; `told` is sealed with the note's
weights (`weightsPayload`, `readWeights`), never a clear column (the sealed store has none for marks; the plain store, for plaintext development users only,
has `note_told`). So, with nothing new to keep in step: forgetting an import removes its told notes (they cite its source, `planForget`), erasing the account
erases them, a topic left out hides them, a value taken out of Personal Info hides them, the sensitive floor marks them, "remember" off keeps none (the
writers check the setting in the step that writes), and the meaning index holds their vectors under the same seal.

**The one new rule: a told note is never a fact about the person.** `filterKeeps` leaves a told note out of every read unless the read says `withTold`, so
every reader that existed (Mepedia's `notes_page` and its count, the pages, Lately, core memory's fill and review, the sweep's memory view, the tidy and the
merges, same-thing matching, subjects, the import's "N new facts") skips them without a change, and a reader added later does too. The readers that ask:
the meaning index (embedding, search, `toldNear`), the told writers (to skip repeats), and the `sylo note` command's lookup by id (so the person can have one
shown, changed or removed). The sweep's look at what a message touches (`relatedFactIds`) never sees one. Without the keys the device's count is every
kept row, as before (no list can be read then either). A source's count of facts (rule 359) leaves them out too.

**Their own room.** Told notes take none of the person's room for facts (`notesAllowed`, 2,000 and 20 a day): an import's told notes never crowd out a
fact said after them. They have a room of their own, `MAX_TOLD_NOTES` (2,000); past it a told note is refused as full, and only told notes stop.

**What the person said to leave out.** A told note that names a topic the person leaves out is never written (the writer is given the list, as the fact
writer in the same step is), and forgetting a subject (`sylo note forget --about`) removes the told notes that name it with the facts.

**Never changed, only removed.** `sylo note edit` refuses a told note, `--ordinary` included (it is what was said); `sylo note remove` and forgetting a
subject take one away. Its removal tells devices it is gone and carries none of its words (no device listed it), and a told note is never put back:
`restore` answers `gone`, so no receipt can bring one into Mepedia as one of the person's facts.

**Written by their own add** (`ToldAdd.addTold`, `notes.ts`): the store's add with what the work had in view, and none of what a fact's add does after it: no
note frame goes to a device (told notes are never shown to the person: owner decision, Dec 2), no Journal entry, no filing, and no
one-thing check, which could otherwise take a told note for one of the person's facts and fade or replace it. Only the count is told, so the sources a told note
cites and their imports' counts follow.

## Who writes them: the told pass

One more call of the background model per batch (`toldRequest`, `askTold` in `apps/edge/src/told-pass.ts`): the replies, each with the person's message it
answers, as data in the user message under a fixed instruction, at most 24,000 code points a call and three calls a batch. Code keeps an item only when
(`readTold`):

- every name (a capitalised word past the first), number and link in it is in the reply or the message it answers; a short form in capitals ("NYC") is not
  held to the name check, its numbers are;
- its quote is the reply's own words (cut to a source ref's 200 code points);
- it carries no card, account or id number, code, password or email address by shape (`carriesToldSecret`; a business's phone or street is kept);
- it is not one of the first three of its reply already, nor the same as another item (three quarters of their words shared, `sameTold`).

A call cut off for a turn writes nothing; one that answers badly gives nothing and the batch's own reading stands. It never changes what the person's facts are.

### From a deep import

The history line may carry `a`, the other side's answer to the person's message (`changes/history_replies.md`), sent only to a server that said
`history_replies`, which a Sylo says to every device that offers it, where it reads them (`#withheldCaps`). The app reads the answers of every export that has them
(`apps/app/src/features/mepedia/deep/formats.ts`) and sends them where the connection said it; no screen shows them or says so. The import's reading runs the told pass over the answers of the messages a batch holds, after the batch is read, and writes the told
notes in the same step as the batch's facts (`HistoryReplay.#write`): `by: "import"`, `outside` (another company's assistant wrote them), cited to the import.
The import's allowance grows by `TOLD_USD_PER_ANSWER` for each fresh line with an answer and its calls by `TOLD_CALLS_A_UNIT` a unit.

### From your Sylo's own replies

The night pass runs it over your Sylo's replies to the batch's messages (each reply after one of them and before the person's next), after the batch is
read, and writes in the same step (`SweepDesk.#write`), `by: "sylo"`, cited to the reply's message. A reply erased or changed since the call is not written
from. **Outside:** a told note is outside unless the one rule (`restsOutside`, asked for the strictest reader, a task) says a task reading that reply would not be
marked: a reply written by a turn that read a page, a mail or a file, one that restated outside words, and one the record has lost all make an outside note,
so reading it later marks the turn as reading the page itself did (`itemOutside`, rule 37). A reply that sensitive work wrote never reaches the call (rule 372,
`sensitiveReply`).

## Who reads them

- **Search** (`sylo note search`): told notes are found like any note, at most `TOLD_IN_SEARCH` (3) in a list (`toldCapped`), each row starting "You were told"
  (or "You were told by the assistant you used before" for an import's), so they never push the person's facts out and are never read as theirs.
- **Turn recall:** up to `TOLD_RECALL_NOTES` (3) told notes nearest the message in meaning, at a cosine of 0.5 or more (`toldNear`, above a fact's 0.45),
  under their own heading after the person's notes, never for a task's brief. By meaning and never by the message's words (the "no gates on wording" rail), so
  a question in Korean or Spanish is offered them as one in English is. Never a sensitive one, one about a left-out topic or one holding a value taken out of
  Personal Info. A told note recall shows marks the turn as any note does (`notesOf` finds told ids): an import's is outside.
- **Readers that show notes as the person's own** (a temporary chat's recall, a Hub app's `notes`) search without told notes: only `sylo note search` asks
  for them (`withTold`), and its rows say what they are.
- No command, flag or help line was added: the prompt prefix is unchanged.

## Privacy

- What leaves the Durable Object: the replies, to the model provider, under the same zero-retention routing and guard as every background call. Your Sylo's
  replies came from that provider in the first place; an import's answers are the person's own export, which the dry-run card says is read.
- Nothing about a told note is logged but counts (`import.read`'s `told`).
- A host that does not keep work (`keepsDetails`) makes no told call, recall reads no told note and search finds none (a told note left from
  such a host is kept and forgotten as any, and read again where work is kept).
- **Rolling back:** code from before told notes reads `told` from no payload, so a told note would read as one of the person's facts. A rollback past this
  change needs the told notes removed first (`withTold` lists them).

## Measured

`plans/improvement-status.md`, session 5 (in the planning folder): the 56 questions before and after, and the flood check on the 100-question sample.

## Open

- A reply's outside mark is read from the reply records, which keep a bounded number of replies; a reply they lost is counted outside (fail closed), so an old
  thread's clean reply may make an outside note.
- Many near-repeats can remain (the same ratio for four uses that differ in more than a quarter of their words); search's cap bounds what a reader sees.
