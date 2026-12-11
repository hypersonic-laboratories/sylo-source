# The morning plan and the week overview

Each morning the person finds their day laid out in the main chat, and on Monday the week. It rides the check-in routine; it is not a second routine.
It is on by default and has its own row and switch in Routines ("Daily plan"); turning it off leaves the check-in running, and the check-in being off ends it.

## Who writes what

The model reads (calendar, tasks, reminders, mail) and writes a small input: one JSON object (`PLAN_INPUT_HELP` in `packages/loop/src/day-plan.ts` is its
schema). Code draws the page. What the model writes on a plan morning is not a message to the person: it is the input, and no one is shown it. The routine's
host (`apps/edge/src/routine-runs.ts`) keeps what the run writes instead of committing or sending it (the transcript it gives the loop holds it in memory,
`apps/edge/src/plan-run.ts`) and drops the run's stream, so a slip in how the model wrote the input (a lead-in, a `json` fence, no fence, a word
or two around it) can never show as text or as code in the chat. When the run ends, `objectsIn` finds the JSON objects in the words and the first that reads as
a plan is taken, and the host commits one message of its own: the page, a `sylo-ui` block built only from Stats, Timeline, Table and Checklist, under a
one-line heading. Words that hold no plan are shown to no one; the day is then not planned and the next occurrence of the morning makes it. No part of the
loop's reply path (`reply.ts`) knows of plans.

So a plan costs one short model write (about 300 to 700 tokens for a day) and looks the same every time. Code, not the model, works out the order of events,
overlaps, the longest free stretch of 09:00 to 18:00, counts and the week's rows (Monday to Sunday of the week that holds the date, every weekday present,
days outside it dropped). It judges no content: the model's brief says nothing in the tasks repeats a priority. The first overlap is said in the Timeline row
(first in its detail) and once more in the heads-up. On Monday the page is the week with that day's timeline above it. Everything is clipped to
`PLAN_LIMITS`, every item is plain words (no backticks, no line ends, no em dash), and the page has no button, link or action. The page has no line of the model's above it: its opening is the heading alone, written by code. An entry's words lose their marks (backticks,
asterisks, tags, control characters) before their links, images and addresses are taken out, so marks that split an address cannot join it when they go, and a heading, quote or table mark at the start of one is removed.

## When it runs

`apps/edge/src/routine-runs.ts` gives the first check-in occurrence of a local day (before 12:00) the plan brief (`planInstructions` in
`packages/loop/src/check-in.ts`) instead of the look. That is about 08:00 to 08:29 local. On Monday the brief asks for the week, today included. Key `checkin.planned`
holds the date once the run ended "done" and the page was drawn (a lone "." plan counts, so a quiet day is not retried and writes nothing; words with no plan
do not, so the next occurrence of the morning makes it; a run whose reply cannot be read logs `routine.look_unread`, content-free). Key `checkin.planrun`
keeps what the check-in's own occurrence was and how many messages it wrote, a count and no word. The words themselves are the model's about the person's calendar,
tasks and mail, so they are kept in memory and nowhere else (storage holds sealed data alone), at most `READ_AT_MOST` (twice the input limit) of them, read once to
draw the page and cleared as soon as the page is posted or none could be drawn. A restart that cuts a run off loses them, and the day is then not planned, so
the next occurrence of the morning makes the page again; a plan morning leaves no plan word in storage. `objectsIn` is one linear pass over those words (a string is skipped whole, one that does not close on its
line costs the rest of that line, at most 16 objects are tried), so hostile text costs no more than its length. Key `checkin.planoff` (set by `watch_set` with `plan`) turns the plan off. Later
occurrences that day are the ordinary look. The run keeps the check-in's own gate: the same fixed reads, no sends, its day ceiling and run limits. A plan
authorises nothing; the page only tells.

## What a look routine shows, and what it raised

A look routine (the Morning plan, the Heads-up, any other that only looks) keeps no list of its own: its memory is its last eight messages, which
the run is told in a seed (`routineSeed`). On top of that the routines share one ledger of what they showed (`packages/loop/src/routine-raised.ts`).

The model writes only a typed input and code writes every message. The Morning plan replies with a `sylo-plan` page whose `top`, `tasks`, `heads` and `ideas`
entries are each `{ key, text, src }`; every other look routine replies with a `sylo-items` block, `{ "items": [{ key, text, src }] }`, at most eight (a bare
string, or an entry with no key, is dropped). `text` states the facts. `src` is the id of the one mail, note, to-do or event the entry is about, as the read
printed it (`idOf` takes off a leading `#`, `Id`, brackets and marks); an idea is about an entry above and cites the same source. Nothing the model says about what changed, and
no sender it names, is read. `readLook` takes the first JSON object in the reply that reads as that input, in any fence or none, and nothing else of the reply is kept.

**What the run read is recorded by code, not reported by the model.** `LookReads` (`packages/loop/src/look-reads.ts`) is built for each occurrence of a look run
(`RoutineRuns.#readsOf`, passed to `sylo.ts` in the run's tool descriptor, which puts `LookReads.wrap` round the context) and records, from what each read
returned, a source: its id, its kind (mail, event, note, to-do, reminder), a mail's sender and conversation, and its words. Two seams carry it. A mail or a
calendar read tells the context's `seen` observer (`ReadSeen` in `packages/cli/src/context.ts`), called by the handlers after the provider's answer was read and
before a word of it is written for the model (`mail search`, `mail read`, `calendar list`, `calendar read`); a note, a to-do and a reminder read goes through the
stores, which `wrap` puts a recorder round (`note list`, `note search`, the memory search by meaning, `todo list`, `remind list`), each answering exactly what the
store returned. A sensitive note is recorded only where the store may read it. The live eval (`routine-repeats.live.test.ts`) wraps its context with the same
class, so what is measured is what ships. Bounded: at most `READS_MOST` sources of at most `SOURCE_CHARS` characters, held in memory for the occurrence and
nowhere else; a run a restart cuts off loses them, and what then cites an id it no longer holds is dropped (silent, and the next occurrence reads again). A body is cut
to `RAW_CHARS` before it is cleaned, so a megabyte of mail costs no more than a short one. A mail's date (`at`) is kept, and a mail conversation's id cited for a
source resolves to the newest mail of it the run read, only when every mail it read in that conversation came from one sender address (anyone can send the subject a provider groups a conversation by), else the entry cites nothing the run read and is dropped. A calendar read records the organizer and the guests' names, so an event "with Sam" names someone the
source holds, and an event's title is kept as its conversation. The recorder is dropped when a look run ends (`OccurrenceReads.end`, only for the run's own reads, so another run ending never drops a look run paused partway);
a slice that ran out of time, which carries on, and a drive that threw keep it until that occurrence carries on or the next look occurrence replaces it.

**News is decided per source, in code (`composeLook`, the one enforcement boundary, called from `#composed`).** For each entry:

1. an entry with no `src`, an idea included, is dropped (`unsourced`): this is why a line on how things stand ("your calendar isn't connected") and an idea to
   connect something are never shown;
2. an entry citing an id the run never read is dropped (`unread`);
3. an entry whose sources are of more than one sender or conversation is dropped (`mixed`), unless every one of them is a note, a to-do or a reminder and news (an idea:
   shown by an earlier entry of the message): a note and a to-do about one thing may be cited together, a told source never rides on a fresh one, and a mail or an
   event never carries another source along, since anyone can send one and the others would be told without their facts: one sender per entry (`keysOf`: a mail's sender address, the last `<...>`
   pair of the header, so a display name that holds an address, or a list of addresses, names no sender; never the conversation id, which a provider derives from a
   subject or a Message-ID anyone can send, and never the sender's domain, which says nothing of who sends from it: `fastmail.com`, a help desk's tenants and `chase.co.com` all share one, so a mail from another
   address of a company is a first for that address, told once; an event's title, never split at a "Dr."; any other source only itself);
4. an entry naming something none of its sources does is dropped (`invented`, `namesInvented`: a capitalised word that does not start a sentence and is no month,
   weekday, short acronym or the person's or their Sylo's name, and is in none of the sources' words: a dentist's mail cannot carry "My Mobile");
5. a non-idea needs at least one cited source to be news (`isNews`), and news is judged per source against its last told content, not by its id alone. The ledger holds, for
   each source it has told, its id, its facts and its content print (`printOf`: hashed tokens of the source's facts, its content words of four letters or more and its digit runs of three or
   more digits; never the words themselves; a mail has none). A source told before whose print is known is news when its current
   print holds a token the told one lacks (a note or to-do edited in place keeps its id and is told again, an event whose time moved too; one saved again with the same words is not), and the
   told record is replaced, so the next run judges against what was last told; a source told before with no print (a legacy record) and a mail are judged as the paragraph after next says;
   an id the ledger never told is judged as itself: one thing is one note is kept at the write (`oneNote`, below), not by a told twin. What the person filed or changed is told by
   code from the person's own changes, once; the model words, code guarantees: in a turn of the person's own that took in no outside content (or on their Notes screen) a note, a to-do or a
   reminder written records a content-free change (`apps/edge/src/own-changes.ts`: kind, id and time, at most 40, kept 48 hours; a task, a routine's run, an import or a sweep records none).
   Each run loads the pending ones as they are now from the stores, by code (`RoutineRunsHost.ownChanged`; a sensitive note is left out before its words are read), records them as read and
   passes their ids to `composeLook` (`options.changed`): each that is news and that no entry shows is added in code's words (`mustInclude`: "Your note: ...", "Your to-do: ...", "Your reminder: ...",
   "Your note now says: ..." for one told before; at most four, the rest stay pending), whatever the model read or said, except a to-do or reminder whose card ("Added to Tasks", "Reminder set") was told in the thread with the change (`OwnChange.carded`, set by `Sylo.#cardsFor`): the person has seen it, so it is neither told nor kept, and a Heads-up with nothing else left says nothing; a list message made only of code-worded entries opens with one plain line ("Since my last message you changed this:", `CHANGED_LEAD_IN`), and a note the model cites in `top` or `tasks` of a page is drawn
   under the heads-ups. An idea that borrows a word of another read note, to-do or reminder it does not cite is held (`mixed`).
   One thing is one note: the notes desk's in-step add, which every writer (turn, task, routine, sweep, outcome) passes, refuses a note that says what a live one does (`sameNote`: the same words, or the same date and thing worded
   differently, sensitive notes included), found by code across the 200 newest live notes, in the write's own step, naming the note by number only (a turn gets the friendly `AlreadyNoted` with the edit hint); an import and the Notes screen stay exact-only.
   A source with no print (a legacy record) or a mail is news only when not told before (the ledger holds the ids it has told), and either the first for its sender or conversation,
   or an unseen id that states a fact (`factsOf` over the source's own subject and words: a new amount, an escalation stem in a clause that reports rather than
   advises, a time still ahead, a date still ahead and nearer than every date the earlier sources of it stated) that none of the earlier-told sources of it
   stated. Otherwise it is `stale`. A reminder with an id of its own and the same facts, a second entry about the same final notice in the same message or the same
   day's other routine, and a countdown are all held;
6. an idea, what Sylo can do about something, needs every source it cites to have been shown by an entry before it in this message (the plan gates its ideas last),
   and no idea before it in the message may be about the same source (one idea per source). An idea never tells a source by itself, so the entry that states
   the facts can still show it later; an idea about a told source is never shown again, whatever its words: ideas are gated by their sources like every entry, and
   no rule reads their words (the word-matching hold, `ideaRepeats`, is gone). With nothing new there are no ideas;
7. an entry whose words state none of its sources' facts and share no word of four letters or more with them (not a month or a weekday) is dropped (`unrelated`):
   a status riding on an unrelated note. A text with neither facts nor such a word is not judged.

A page for the date the ledger last paged (`RaisedLedger.paged`, the routine's own day, never the model's date, set when a page is shown) is news alone: it draws no weather, no events and no week day, only
the entries that pass the gate, and is none when no entry passes. So a Run now or a chat-started plan with nothing new posts nothing and never lists the agenda
again. The first page of a date is the day's plan: an entry made only of the day's own things (an open to-do, a note or reminder
of the person's that states a date of today or tomorrow, an event of today) is not held `stale` although it was told before, and the page the model wrote has the to-dos and dated
notes it left out put in by code (`completedPage`); once the page is shown, `paged` holds and only news is shown the rest of the date. A list (Heads-up), a mail, a sensitive
source and a date already paged keep the told-before rule. A Run now and a scheduled run compose the same way; "chat-started" is only a matter of timing.

The plan's free text, which cites no source (the weather, an event's title and note, a week day's note and heads), goes through the same check against everything
the run read, the person's names and the place it was told: a field that names something none of it holds is left out, and an event that does is dropped (`invented`).

An entry already shown in the same message counts as told for the entries after it. `composeLook` writes the message: a page is drawn by `planText` under its
heading, a list is the item's words (one item) or a `- ` line each. The routine host commits that text and nothing else. A reply with no readable input commits
nothing (`routine.look_unread`), and so does one with nothing left (`routine.repeat_held`: counts only, with how many were held for each reason); no word the model
wrote outside the input, no fence, no JSON and no key can reach the person. Entry words are cleaned to plain words with no link, image, address, backtick, tag,
internal id (`#21`), or heading, quote or table mark at the start, and a line past its room is fitted at a sentence, a clause or a word (`fitWords`), never cut
mid-word or with an ellipsis.

**The ledger.** What was shown is merged in once the message has a seq (`mergeRaised`): the items (key, sender from the source's address, words shown, facts,
how often, seqs, whether answered) and, new, the told sources (id, keys, facts, the seq of the message, answered). Sources are pruned after 30 days and kept to
`SOURCES_KEPT` (`keptSources`): past it the oldest followers go first, never the newest source of a sender or conversation, and the facts of one that goes are folded
into it, so old mail is not told again as the first of its sender; the person's reply to a message marks what it raised answered and clears the facts of the sources it told, so the sender may be told again
(`markAnswered`). The ledger is sealed to `core` in this object's storage (`routine.raised`), never sent to the backend, and read as empty when it cannot be opened;
`readRaised` accepts the earlier sealed shape (items only) and reads it with no sources. The log line `routine.raised` carries counts only (items, fresh, changed,
repeated, sources); `routine.ran` carries what a look run read by kind (`read_mail`, `read_note`, `read_todo`, `read_event`), counts only. The next run is told the ledger's item lines (key, sender, the words last shown, how often, whether answered). The Morning plan's words ask only
for what is new since the run last said something; trivia is not asked for anywhere.

**What is not built here.** A one-time setup card for a missing calendar is the onboarding's to own. In a look run, `LookReads.wrap` also wraps the connectors: a
mail or calendar read with nothing connected is refused with "Nothing to read there; leave it out of the message." (`LOOK_NOT_CONNECTED`) in place of the chat's hint
to say so and offer the Connect card, which stays chat-only (the CLI files are unchanged, and no card is owed). The plan says nothing of a missing connection. No routine's words offer to connect a calendar: the offer was an idea that came back across plans, so it is gone from the Morning plan's words
(the earlier wording is in `REPLACED_MORNING_PLAN`, and an account that never changed its words is given the new ones). The Heads-up's words name notes and
to-dos besides mail and calendar, and its brief (`LOOK_ITEMS`) names the reads (`sylo note list`, `sylo todo list`) so a run does not search a note by an empty query; a new note can surface (`REPLACED_HEADS_UP` freshens the old words the same way). `sylo ui show` is not on the look gate (`LOOK_READS`), and no look routine's words may name a command outside it.

## Not in it

Weather: the check-in's reads have no `web`, so the routine's brief tells the model to leave it out.
A plan asked for in chat: with no tool to hand a page over, what a model writes in a chat reply is its own text, and the loop's reply path is not changed here.
An empty day: the check-in writes nothing (a lone period), so there is no page saying so.
