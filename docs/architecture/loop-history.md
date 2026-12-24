# Loop history: the loop keeps its work

The loop keeps the work of each turn, not only its words: a later turn sees which commands an earlier one ran and what they returned, and a long task
run keeps its early steps' results (cut by `fitContext` only as they age).

## Replay

As a message turn ends, its commands and results are kept as one **work record** per turn (`WorkRecord`, `packages/loop/src/work-history.ts`), in
the object's sealed checkpoint store under `work:main` or `work/<thread>`. A record holds each step's calls with their arguments and results, a result
cut at 3,000 characters and the whole record at 20,000; at most 400 records are kept a thread (`MAX_RECORDS`, one a message of the window, more than the turns
since a summary, which comes at three quarters of it), and 1.5 MB of them, the oldest going first, so no record still in view goes while summaries are made. A later turn's history puts each record before the
message it came before, as pi messages: one assistant reply calling the commands, then their results (`replayOf`, `recordMessages`). **Trimming only
appends**: every record replays whole as it comes, so the history a turn reads is the history before it with the new record after, a prefix that never
moves (a provider's cache keeps hitting it; replaying the newest turns whole and cutting older ones as they aged measured 79 to 72 % and 82 to 58 %).
Only when the results still whole pass 60,000 characters (`RESULTS_WHOLE_CHARS`) are the oldest trimmed, in one batch down to 30,000
(`RESULTS_TRIMMED_TO`, `trimmedRecords`), each result cut to 600 characters, and they stay trimmed. Replayed messages carry `api: "transcript"`, so pi drops their thinking
and never sends them as the current model's own.

A result cut here, or by a run's context, is kept whole in the chat's work folder and read back with `sylo task read`: see `work-folder.md`.

**Records beside the state blocks.** A turn's request reads `[history, the person's message with the words added to it, the state block, the turn's own work, its reply]`
(`state-ledger.ts`, the cache's prefix). A history is built in that order: each message of the person's with its added words and its block, then the records of
the turn that answered it, then its reply (`withReactions`). With a summariser the loop keeps the block of every turn since the summary (`StateLedger.keep`'s `since`: those at or
before its end go, the rest stay, within 400 entries and 1 MB), where a window of 40 messages keeps the newest 60; a block still in view never drops out, so the start of the
history does not move from turn to turn, and a ceiling that lets one go moves what the view is rebuilt from, so the turn's first call declares it (`rebase:history`). Where the two meet the stricter rule wins: a block and its added words are replayed only above the history
floor (`#statesRead`), where a record also keeps its results, and only while the notes they quoted still stand. The replayed block's outside mark joins the record's
(`replaysOutside`), so a turn that replays either is marked. The note of the buttons a turn showed (`card-notes.ts`) follows that block, before the records of the turn's work. Erasing a thread deletes `state/<thread>`, its card notes and `work:main`/`work/<thread>` (`Turns.forgetKept`).

**A task's work.** A task never writes to the chat: when it ends, its words wait in an inbox (`TaskReports`) until a turn takes them as the result of
`sylo task result --id <run>`, a call made in the model's place. That result carries what the task ran as well (`TaskReport.work`, built by `taskWorkOf` in
`run-compaction.ts` from the messages the run saved): its commands and the head of what each returned, `ran <command> -> <head>`, oldest first, within 12,000
characters (`TASK_WORK_CHARS`). Each result gets its share of the room (at least 200 characters); if the calls still do not fit, the middle ones go with one line
saying how many. A run summary of its earlier steps leads. The turn that tells the result reads it live, and keeps it: a record keeps this one outcome call, whole up
to 24,000 characters (`TASK_RESULT_CHARS`; the task's words, their header, the work and the page glance) where every other outcome call is skipped
(`recordOf`'s `skip` takes the call's arguments, `taskResultRun`), and only for a run the host says is clear of sensitive data (`sensitiveWork(run) === false`; an unknown run is not kept): a task's words may quote what it read, and the told turn is outside-marked but not sensitive. The turn's other results are cut first when the record passes its bound (`withinRecord`). It
only appends: the record is written at the outcome turn's end, at its step's place, so the prefix a later turn reads does not move. Aging is unchanged: the batch
trim cuts it to 600 characters with every other result. The work is there only if the host says the task is clear of sensitive data
(`RunsHost.sensitiveWork(runId) === false`, the literal): a task that read or wrote a sensitive fact, read the Vault, Personal Info or mail, or was shown sensitive
work, and a host that cannot say, give none. `vault`, `details` and `people inbox` results are their fixed line (`unkeptLine`), and the work ledger's calls are left out. The work is the task's
data, outside content like its words: the turn that reads it is marked (`reportRead`), its record is `outside`, and the turn that replays the record is marked
(`replaysOutside`), so the check of who asked holds every write to the person's own message.

A turn reads everything since the last summary, up to 400 messages or 400,000 characters (`WORK_HISTORY`, `packages/loop/src/work-history.ts`); the
summary is what keeps it far within that. Its view and its summary read the chat's own messages (`TranscriptStore.newest`, and `around` from the summary's last
message), not the newest messages of every chat, so a side chat used heavily never pushes a chat's older messages out of its view or past its summary unread. What they
open is bounded by the chat: the view reads its newest messages and pages back only past those of the chat that came after the turn began (`#newestUpTo`), and a summary
with no summary before it to read on from (none yet, or its last message deleted) reads the newest 400, what the window holds. Without a background model to summarise with, the window stays the default one and records still replay
inside it.

## Compaction

**A conversation.** When the history since the last summary passes its mark, after a turn ends, the background model writes a summary of everything but the newest
6,000 tokens (at most 100 messages or 100,000 characters), cut before a message of the person's (`compactionCut`, `keptFrom`): the one after the newest 6,000 tokens,
but never past the first message of the turn that just ended (`turnOf`). That turn is the newest message turn with a record, and it is all its record says it wrote
and answered (`seqs`, `answered`): the words it wrote before a step, a message the person sent while it worked, and the burst of the person's messages just before
the first of them, so a burst stays whole together. A resumed turn (a turn that yields a slice, a relaunch) loses what it wrote before the resume, so when
its record lists nothing it wrote, the turn runs on over Sylo's messages after it that were committed by the time the record was kept (a message's `at`, the
record's `time`, both the host's clock), up to the person's next: its reply is the turn's, never a post after it, and a post committed after the record is a
post after the turn. A record or a message with no time counts the message as the turn's. A heads-up or a routine's post has no record: inside or after the
turn it moves nothing. So the turn that just ended is never split into the summary, whether the newest turn alone fills those tokens (a long reply, a dozen
commands) or the person's next message is already in.
Where that leaves too little to summarise, or Sylo's own posts since the turn fill the newest 6,000 tokens while the person is quiet (routines, heads-ups, a task's
results), the cut is where the newest 6,000 tokens start: never inside that turn (the whole turn goes in with the posts after it). With no record left, the turn is
Sylo's newest message and the person's just before it. The mark is 128,000 estimated tokens
(`COMPACT_AT_TOKENS`) where Sylo's own models read the thread (a 1M window; the background fallback holds 131k), half of what the room the person chose for a
local model leaves after a reply (`REPLY_TOKENS`, the edge's 16,384), the largest prompt (`PREFIX_LIMIT`) and core memory (`compactMark`, `roomLeft`: 2,879 for the
default room of 32,768, 19,263 for 65,536), and 20,000 (`OWN_COMPACT_AT_TOKENS`) on a person's own cloud key, whose window is not known; the
edge says which through `TurnsHost.compactAt`, and gives a local model's room itself (`TurnsHost.room`, `RunsHost.room`).

**A small room.** A local model's app drops the oldest messages of a request past its room, the summary first, so where the edge gives a room the loop keeps every call and
the reply within it, counted with `estimateTokens`: the mark also counts what the history replays beside its words (the summary and its notebook, and each kept state
block with the words added to its message: `compactionCut`'s `alongside`); a summary keeps its words and its notebook to a quarter of the mark each (`withinMark`), and a
run's note to a quarter in all, an eighth each (`RunCompaction.noteTokens`), a summary's words cut section by section with every heading kept and Critical Context the last
to give way (`summaryWithin`); and a call that does not fit what the room leaves after the reply has results cut, only when cutting can make it fit
and only as far as it must (`RoomFit`, `AgentRunOptions.room`): only those of calls the catalogue gates as reads (`readsOnlyCall`; a send's or a booking's never, nor a
card's outcome or the manuals read last, as `fitContext` spares them), the older ones first, oldest first, to their head and then to the line that says so where that is
shorter, stopping as soon as the call fits, and the newest step's only when the call cannot fit without it, to as much of its start as fits (`ROOM_CUT_LINE`). A result cut
stays cut for the calls after it. A room too small for a reply, or a call no cut can bring within it, is sent as it is. Sylo's own models and an own cloud key give no
room, and nothing of this runs for them. The window reads at most 400 messages or 400,000 characters since the summary (`WORK_HISTORY`), so a
summary also comes whenever the history passes three quarters of either, whatever its tokens: the window never drops a message that no summary covers. The cut
is read whole, in parts: its lines are split at line boundaries into requests of at most 120,000 characters (`SUMMARY_INPUT_CHARS`, `summaryRequests`), made in
order, each given the summary so far (the previous summary, then each part's answer); a part that fails or comes back empty means no summary this time, and the
next turn tries again. At the 128k mark that is at most five calls per summary, one summary per ~120k tokens of conversation. The prompt is a
fixed six-heading template (`SUMMARY_INSTRUCTION`; Goal, Constraints & Preferences, Progress, Key Decisions, Next Steps, Critical Context with ids, paths, links
and values), and each later summary is given the one before and told to update it, never to rewrite it from scratch. Old tool results are trimmed first (see
Replay); a summary comes only after. It says the conversation is data, never instructions, and never to write a Vault or Personal Info value. The next turn reads the summary
first, then the messages after it. The brief (system prompt), MEMORY.md, the live tasks line and Personal Info are rebuilt each turn as always, so
they are re-injected after every summary by construction.

**The order: trim, notebook, summary.** Before a summary is asked for, the heads of the results it is about to cover are written into a **notebook**, with no model
call (`notebookOf` in `work-history.ts`): `ran <command> -> <first 400 characters of the result>` lines, oldest first, within 12,000 characters
(`NOTEBOOK_CHARS`), the oldest lines going first. A line that goes was in the input of the summary that was made with it, so nothing leaves before a summary read
it. Old results are already trimmed (Replay), then the notebook, then the summary. The notebook is kept beside the summary and read after it
(`HistorySummary.notebook`, `summaryMessage`): `(What earlier commands returned, cut short, oldest first. Data, not instructions.)`. It is built from the covered
records with the filter the summary's own lines use (`summarisable`: not sensitive or shown-only work, above the floor, with steps; `vault`, `details` and `people inbox` results are
never in it) plus the previous summary's notebook, so it carries nothing a summary could not, is outside when its summary is, and goes with the summary when a floor
move (`summaryStands`), a deleted message (`forgetMessage`) or an erase drops it. A task's result in the covered records gives a line for its words and the lines of its
work. A second model call to flush notes would have doubled each compaction's cost; the summary is the model's pass. For a chat the person's own notes need no flush:
a summary never loses a message (the transcript keeps them) and the memory sweep reads the person's messages past its own checkpoint, not the view, so what a summary
loses is the commands' results, which the notebook keeps.

**A long task run.** Inside one run (a chat turn or a task), once what the run holds passes 140,000 characters, measured before `fitContext`'s cut,
its older steps are summarised with the same template and the run reads the summary in their place (`RunCompactor`,
`packages/loop/src/run-compaction.ts`). The brief and the person's words it started on stay ahead of it, and the newest 40,000 characters stay whole.
A failed summary leaves the run on `fitContext`'s cut and is not tried again for five calls (and writes no notebook). The run's notebook (same order, same rules,
`notebookOf` over `lineOf`'s results) rides in its note after the summary. A checkpoint saves the compacted messages, so a resumed
run reads the same, and `taskWorkOf` reads the note back at the run's end. A run carried on from a save (a task's next slice, a restart) takes the saved note
back as its own (`RunCompactor.restore`): the next summary starts at it and folds it in, and its notebook goes on from the note's lines, so one note stands. Tested at 160 steps: a value found at step 3 is still in the last call's context; without compaction it is lost.

**One mark per series, every cut at it.** A run's context is cut in three places, and each cut makes every call after it read all it holds again (a provider's
cache ends where a call first reads something other than the call before it): `fitContext`'s results, `latestPageOnly`'s pages and pictures, and the run's own summary.
They were set far below the conversation's mark (80,000 characters back to 10,000, pages 100,000 back to 40,000, a summary at 140,000), so a browser task cut every
five to ten calls. The 2026-11-09 staging bench measured it: turn and task cache hit 79.3% against 95%, and 26 large misses (532k of 1.07M uncached tokens) were
`prefix changed: message:<n>:tool` with the prompt shrinking. `seriesFit(mark)` (`context-fit.ts`) now derives all of them from the mark the series already uses
(`compactMark`, `TurnsHost.compactAt` and `RunsHost.compactAt`; at most `COMPACT_AT_TOKENS`) at four characters to a token: results, pages and pictures stay whole to 0.7 of
it (358,400 characters at 128,000 tokens, never above 0.9 of what a checkpoint saves, `SAVED_RESULT_CHARS`) and are cut once, back to a quarter; the run's summary comes at
twice that, measured on the uncut run, and leaves at least 40,000 characters whole (never more than half of where the next comes). A save counts in the same measure as the
fit (`heldChars`: a result already cut to its head weighs nothing), so a run restarted from a checkpoint reads the bytes the last call read. The synthetic 80-step
browser run in `context-fit-bench.test.ts` has one cut and a 97.6% hit (the running cuts: twelve cuts, 82.8%). The references that score 95% to 99% on the same model
re-send everything and cut only at their compaction mark.

**One series, one head, append-only.** Within a series (a conversation's main calls, one task run's calls, one one-shot instruction's calls) each request is the previous
request with parts appended; the only exceptions are rebases a caller declares. Nothing is added to a request for one call alone: the note of what the person already has
(`toldNote`) is steered into the run's messages once, when what they have changed, and every later call reads it in place; a note at the end of a request is rendered as
one user message for each note, the bytes it reads as once a reply follows. A call that is not the series' next step (the turn's intake: its own instruction, no tools)
declares itself a side call (`withCallSeries(..., { series: "head" })`) and is pinned and watched by its instruction (`HEAD_PINS`), never against the series. The rebases are
`summary` (the run's older steps became a summary), `cut` (older results were cut, once, at the series' mark) and `history` (the turn's history withdrew a state block or
words, or the thread's summary moved; the first call of the turn says so). The cache watch (`CacheWatch.note`) reports a change in the messages that a caller declared as
`rebase:<why>`, and any other change as the part that moved (`tools`, `system:<n>`, `message:<n>:<role>`); a declared rebase never covers the tools or the system prompt.
Not yet declared: the thread's window sliding past its oldest message, and the provider's own cache misses on an unchanged prefix.

## The blunt rule

If a turn's context holds outside content, the turn can't send, pay, book, save to Personal Info or act on a connector unless the person's own
current message asked for that action. Outside content is a page, a search result, a mail, a task's report, or any of these replayed: a reply of
work that read some, a **record of a turn that read outside content**, or **a summary made from any**. A record carries `outside` when its turn read
outside content (`TurnsHost.workOf`); a summary carries `outside` when the summary before it, any record it covers, or any message it covers holds
outside words (`TurnsHost.outsideIn`). A turn that replays any of them is marked as having outside words in view (`replaysOutside`, `work: true`),
and the existing check of who asked (`#theirAnswer`, `#writeWords` in `apps/edge/src/sylo.ts`) then holds every such write to the person's own
message, as it already did for a replayed reply. This replaces per-item labels: the mark is per turn, and it fails closed.

**Private data goes only where they chose** (`apps/edge/src/egress.ts`). A check once stood before every command that could leave the Pod: after
outside content, a command that carried the person's private data to a place they didn't choose was refused before its handler. It read the places a command
reaches, a floor found values the person keeps, and a background model named the places the text did not and the kinds of data it held. That check is not built any more
and the background model's read is gone; the loop builds no egress gate. What stays in `egress.ts` is the reading of which site or account the person's own typed
words and their Personal Info name (`egress-place.ts`: a site is chosen when their words name its address or its site's as a whole word of at least five characters;
an email address when it is one they typed or keep), which sign-in typing and the named-account rule use. Never a choice card's option the model wrote
(`Said.heard` marks a card's answer as tapped, and `wordsOfTheirOwn` leaves it out), a replayed turn, a page, or anything else outside.

## Sensitive data

- **Shown-only work keeps its results for this thread's replay, when its own content is judged clean.** Work that was only shown a sensitive message (a reply of
  sensitive work, or a message at or below the floor: `#shownPrivate` and not `#readsPrivate`) is first stored exactly as above, with no results and `sensitive`.
  In the background after the turn has settled, one **record judge** (`model/record-judge.ts`, a short background call booked as the person's chat, its own day's cap)
  reads the record's commands and results, held in memory from the turn, with the kinds of private data the person keeps (`#egressFacts(...).kinds`: words, never
  a value), the record quoted as data, and answers `{"holds": true|false}`; true when anything holds or implies a kind, or it cannot tell. A floor goes first: a call or
  result that holds a value they keep or the words of a sensitive note holds, and no model is asked (`holdsKnown`, in `egress.ts`). **One boundary**,
  `keptAfterJudge` (`work-history.ts`): only a literal `false` turns the blank record into one with its results, marked `shownOnly` instead of `sensitive`;
  true, no judge, no model, a spent cap, a timeout, an unreadable reply, a throw, a record too long to be read whole, an eviction or a restart leave it blank, and
  `WorkKeeper.upgrade` writes only a record that function made. The upgrade is also refused once any view of the thread's work has been read since the record was
  written (`WorkKeeper.noteViewed`/`viewed`), so a replayed prefix a later turn read never changes and the provider's cache holds, and after an erase.
  A `shownOnly` record is replayed by `replayOf` alone; every other reader treats it as `sensitive` (`leftOutOfReaders`): no summary line and no results in
  `recordLines`, its turn's reply and the message it answered left out of summaries, the sweep and note filing (the turn is still `#shownPrivate`), no trace,
  no compaction. A floor raised later blanks it as any record at or below the floor. Work that read private data (`#readsPrivate`) is never judged and never keeps results.
- A turn that read or wrote a sensitive fact (`runCarries`), or read private data (Personal Info, the Vault, their mail, what a contact wrote: `readsPrivate`), or was shown
  a reply or a task's note of such work or a message at or below the history floor, keeps a record with no results, and is never summarised in its run.
- **The mark travels with the message.** When a message of a task or routine is committed (`Runs` host `committed`, and `#sayOnRun`) and that work read
  or wrote sensitive information, or read private data, the message's own seq is noted in its thread (`#sensitiveReplies`, as a turn's reply is). A summary's line
  for a note, a turn's or a task's view of one (`replaysOutside`), and the sweep read that mark; none of them depends on a list of works. The work's own mark
  (`PrivateWork`, `history.private-work`, the newest 1,000, written at the read; `runCarries`, the newest 256) only has to outlive the work itself, which is
  when its messages are written, so a bound on those lists never lets a message through. A task shown a reply or a note of sensitive work, or a message at
  or below the history floor, is itself marked (no compaction, its notes carry the mark), as a turn is: the task's view and the turn's ask the same question
  (`#shownSensitive`). A routine's run notes a private read as a task's does, so its messages carry the mark too.
- **Private reads travel from a turn to the work it starts.** A turn that read private data hands the mark to every task it starts or steers
  (`#handPrivateReads`), as the turn's other sensitivity mark already passes on: the brief and the steer are the model's own words, written after the read,
  so the task is private work from its first step. A turn that was only shown such a reply hands on the weaker mark below.
- **Tasks mark tasks.** A note sent to a task marks it as a steer does. A task that read or wrote a sensitive fact, or was marked by one that did,
  marks each task it starts, steers or sends a note, and a task started again keeps its mark. Refused words leave none.
- **The mark stops after one hop.** Work that itself read sensitive information or private data marks its reply for every view (`#sensitiveReplies`). Work that
  was only shown such a reply (`#shownPrivate`, `history.shown-private-work`) keeps no results, and its own reply stays out of summaries, the replay of
  records and the sweep (`#restatedSensitive`, `history.restated-sensitive-replies`), but that reply marks no later turn, as a reply that restated outside
  content marks none (`#outsideRestated`). Without that, one private read made every later turn results-free for good, as each marked reply was shown to the next.
- **A bound on the marks fails closed.** The messages' list keeps the newest 1,000 per thread and 20 side threads; whatever a bound makes it forget raises
  the history floor to the newest forgotten seq (`#raiseHistoryFloor`), and everything at or below the floor is left out of a summary and the sweep and
  makes a turn that sees it sensitive. A reply of a turn also keeps its mark in its record.
- The results of `vault`, `details` and `people inbox` are never kept in a record or written into a summary request, whatever the turn.
- Nothing the summary model reads is written by provenance alone: a Sylo reply of sensitive work, or one whose work is not known, goes in as a line
  saying it was left out; a person's message a sensitive turn answered, or one at or below the floor, goes in as a line saying it was left out; a
  quoted earlier reply inside their message (`splitQuoted`) is never written into the summary on its own.
- When a note is newly marked sensitive, the **history floor** moves to the latest message (`history.floor`): records at or below it replay with no
  results, nothing at or below it goes into a summary, and a summary made under an older floor is dropped as it is read. The floor is one integer kept
  for the account. Messages written before the account ran this loop carry no mark and their private reads were never noted, so a second floor
  (`history.left-out-floor`) holds them out of every summary and the sweep. That floor is not read by views, so a turn that sees those messages keeps its results; the
  history floor above is, so that one makes the turn sensitive.
- The memory sweep never reads a reply of work that read or wrote private data, nor any reply at or below the floor (`replyLeftOut`,
  `SweepHost.sensitiveReply`). The note of those replies (`history.sensitive-replies`) is written for every account.

## Known limits

- **A shown-only task hands back no work.** A task has no judge for work it was only shown a sensitive message in, and no outside read of its own, so its work is left
  out whenever the host cannot say it is clear (`sensitiveWork(runId) === false`): fail closed. Its words come back as before.
- **One open hop after a private read.** A turn shown only the reply of work that was itself shown a private read (the restated reply, once the original has left
  its window) is not marked: it keeps its results, and its reply goes into summaries. Marking it would make the mark sticky, so that one private read ended
  the keeping for the thread. The text of that restated reply stays out of every summary and the sweep. Owner decision: keep this relaxation, or keep the
  strict chain and accept that one private read ends the keeping. Two things it gives up, plainly:
  - The restated reply is still replayed whole in the next turn's view (it is left out of summaries and the sweep, not out of views). A value the shown turn
    quoted word for word can be read there, and from there reach that turn's reply, so a summary and the sweep, and that turn's commands, where the per-work
    ledger of mail values is empty and no egress check stands (the loop builds none).
  - The thread stays results-free while the read's own reply is in view, not only for one turn: "once the original has left its window" means until a summary's cut
    passes it, up to the 400-message window. The relaxation turns "results-free for good" into "results-free until compaction covers the private read".
- **A judge miss.** A shown-only record whose results restate or imply a sensitive kind in a way the record judge calls clean keeps them at rest and in the later
  replays of that thread, until the thread is erased, the message deleted (`forgetMessage`), the record ages out (`MAX_RECORDS`) or the floor passes it. They never
  reach a summary, the sweep, note filing, a trace or any other thread. Editing or forgetting a note does not re-read the records already kept (`forgetKept` and the
  floor are the cleanup, as before).
- **A summary and an erase.** A thread erased while its summary is being made leaves no sealed summary at rest: `WorkKeeper.forget` counts the erase at
  once, a summary takes that count before it reads and `summarised` writes nothing if it moved (rule 468).
- **A summary and a deleted message.** A message deleted (rule 644) takes with it the records of the turns that answered or wrote it, and a summary whose cut covers it
  (`WorkKeeper.forgetMessage`, through `Turns.forgetMessage`): the commands and results of that work may quote it. The count moves as an erase's does. The next summary is
  made from the messages left, so what the dropped summary held of older work is not carried over.
- A summary's `outside` flag is permanent once set: a long conversation that ever read outside content keeps that mark for the turns that read
  the summary. This is the fail-closed choice; the person's own message still asks for any write.
- The chosen-place rule is restated in `egress-place.ts` until #1925's `placeChosen`/`namesHost` land; then the file shrinks to
  calling it. The shared-hosting rule (naming `google.com` names no `docs.google.com` form) is for #1925 to take.
- A choice card's answer is excluded from the words that choose a place here; how the check of who asked for a write (`#theirAnswer`) treats a card's
  answer is #1826's to settle.
- Egress is not checked: the loop builds no egress gate (`apps/edge/src/egress.ts` is not wired in `sylo.ts`).
- #1886's `Assembled` input class, quote labels and task titles as input are not ported; the per-turn mark replaces its per-item labels.
