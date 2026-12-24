# Where Sparks go

Every paid piece of work books its cost on the account's ledger (`apps/edge/src/account-spend.ts`), and Sparks are those dollars at a fixed rate
(`apps/edge/src/sparks.ts`). Since client protocol 1.106 each booking also names **what it was for**, one of a fixed set of categories, so the
person can see what their week went on and the team can see what the work costs.

## The categories

`chat`, `tasks`, `browser`, `images`, `video`, `music`, `uncensored`, `calls`, `mepedia`, `imports`, `feed`, `connectors`, `other` (`sparksCategories` in
`packages/protocol/src/client/frames.ts`; rule 931 says what each covers). A category is the kind of work, never what it was about.
`video` is the short clips `sylo video make` makes (`apps/edge/src/video-desk.ts`, rule 203): the video desk's maker and its own ledger book it, at the cost the provider reports ($0.40 a clip, 40% of a free week), and the person's breakdown shows it as Video. `images` is still where pictures go.
`uncensored` is the Uncensored model's own calls (client protocol rules 1135 to 1142): a side chat the person fixed to Uncensored books its replies and tool calls with `ledger.as("uncensored")`, at the provider's cost or, when it reports none, tokens times the price pinned beside the model id (`apps/edge/src/model/uncensored.ts`, converted at `SPARKS_PER_USD` with no multiplier), held to a day's cap of its own in dollars over the account's ceiling (`withUncensoredDay`; no mode lifts it). A search or a picture made from an Uncensored chat is booked under its usual category. A device without `uncensored` is told the row as `chat`.
`mepedia` holds the memory's own work: the sweep, the filing, the pages, and the upkeep's passes (the brief's lines, the tidy, the reflection, the second look at marks, core memory's and the learned skills' reviews, the outcome notes). None of them keeps a day, a share or a count of its own: each model is built on `ledger.as("mepedia")`, and the account's day alone bounds them. While it has no room the guard sends nothing (`day_limit`), and the work is held, not failed, until the next day (client protocol rule 475).
`music` is the songs `sylo music make` and the Music app make (`apps/edge/src/music/desk.ts`, the commands spec's rule 264): the desk is handed `books("music")` only, at $0.15 a generated minute (a default take about a third of a free week), with the $0.0005 of making an added song's own cover small, and a device without `sparks_music` is told the row as `other`.

## How a booking gets its category

`AccountSpend.record(usd, calls, category)` takes the category as a required argument, and the model, search, picture, transcription, embedding and
Composio layers are never handed the ledger itself, only `ledger.as(category)`, a guard that books under that category. So an untagged spender does
not compile. `tools/src/paid-calls.test.ts` also reads `apps/edge/src/sylo.ts` and fails on a bare ledger handed on, a booking with no category or
a word that is not one. A run's model work is booked as `browser` when the run is a browser task and as `tasks` otherwise (`Runs` host `model(work)`).

Two judgement calls, stated so nobody has to guess: a run's tool search books as `tasks` even when the run is a browser task (only its model work
books as `browser`), and the search behind an approved send books as `chat`, the conversation it was approved in.

## What one task took

The account's record (`run.end`, 500 lines or 7 days) names no task, so a task's page used to say nothing of what it cost. When a task ends, `Runs` keeps six counts with
its sealed record (`Run.record`, made by `recordMember` in `packages/loop/src/runs.ts` from the same result `logRun` is made from): its own model calls, the steps it took,
fresh and cached input tokens, output tokens and its Sparks. `run_detail` of an ended task carries them with the capability `task_record`, and the task's page shows one
line and, on a tap, the rows. They count the task's own replies and command fees; the small judging calls the account books for it (the press check, its head and
summary) are not in them. No word of the task or the person is in the record.

## Calls in flight

A paid model call is checked before it leaves and booked after its stream ends, so calls begun together (a person may run up to 32 tasks at once) could all pass the same last
room. `SpendGuard.begin()` is the one boundary: `ModelCall` (`model/stream-fn.ts`) takes a place from the account before building a request on Sylo's model, and gives it back once
the call is booked, whatever way it ended. While places are held, the week and the day count each as `IN_FLIGHT_CALL_USD` ($0.02, a heavy step, not the 128k-in worst case) and one call,
so a call is refused when the calls ahead of it would leave no room. The count lives in memory in the account's object, since a restart ends every call. A call on the person's own model
holds no place (it costs no Sparks; `allowsOwn` holds it to the day's count).

A refused call names the limit that refused it, from `SpendGuard.stops()` (`week` or `day`, the places held counted), on its `ModelCallError` and on the failed reply
(`limit:week`, `limit:day`). The run that ends on it keeps it (`AgentRunResult.limited`), and its line in the chat and its `run_end` (capability `run_end_limit`) say that
limit. They don't read the account again at the run's end, where the places that held the room may have been given back by then.

## Before the week runs out

When a booking takes the week past `WEEK_LOW_AT` (80%) of its Sparks, and not past all of them, `AccountSpend` tells its host once a window (`weekLow`, kept under
`sparks.low` like the end of the week's `sparks.said`). Your Sylo then says one line in the thread, outside any turn, in the plan card's words ("About 18% of this week's
Sparks left. They refill in about 3 days."). The line only tells the person. Nothing is held or refused because of it.

## A deep import's own allowance

A deep import replays the person's history through the night pass and pays for it from one allowance sized before it starts, not from the day's ceilings. The
import keeps its ledger itself (`ImportLedger`: source id, `capUsd`, `capCalls`, `usd`, `calls`; numbers, in its own storage) and hands the account an `ImportAccess`
(`ledger()` and `book(usd, calls)`); `AccountSpend.importGuard(access)` is the one guard that may pass the day's ceiling, and only for the category `imports`. Its
`allows()` holds only while all three have room: the week's Sparks (the plan's allowance stays the cap on everything but the filter's checks, below), the import's ledger under both caps, and the account's
day under its ceiling raised by the import's allowance (the import still asks the day; it is only not stopped by what other work left in it; the raise is the whole
allowance because the day already holds what the import booked today). Every booking goes to the account's day, week and `imports` row exactly as any paid call, then to the
ledger. `limit()` says why a call is refused (`week`, `allowance`, `day`), so the import can pause until the week renews or stop and offer to carry on. No ledger, no pass; a
guard made with `as("imports")` is under the ceiling as always. The page pass and the merge of the import take their models built on this guard
(`ArticlesDesk.rebuild(limits)`, `DreamingDesk.merge(limits)`; see [Mepedia](mepedia.md)).

## The filter's checks: in the day, outside the week

The one paid work the week's Sparks do not hold is the check of an item another person sent (`apps/edge/src/model/safety-judge.ts`; multiplayer design, "The filter"):
messages between people cost no Sparks, so a person whose week is used up is still protected, and a stranger can't spend their week. `AccountSpend.safetyGuard()` is its
one guard, a `SafetyGuard`, the only type the judge takes:

- **It asks** the account's day (its dollars and calls under the plan's ceiling, every call in flight held against it) and a cap of 2,000 checks a UTC day
  (`SAFETY_CHECKS_PER_DAY`, the checks in flight held against it). Never the week.
- **It books** to the day (so the checks count towards the ceiling the person's own work is held to) and to the day's `safety` row, and nowhere else: not the
  week, not a Hub app's line, not a task's row, even under `inRun`.
- **The cap holds.** Other people decide how many items arrive, so they cannot make the account spend more; a
  check past the cap or the day is not made, and the item is then not folded and is never added on its own. The cap reached is said once a day in the log,
  `spend.safety_cap` (`{ day, calls }`).
- **`safety` is a team-only row,** like `storage`: it is in `LEDGER_CATEGORIES` and the `spend.category` lines, not in `sparksCategories`, so the person's week, its
  breakdown and the client protocol never carry it, and no protocol change was needed. The guard names no `category`; at a home the relay's gateway would book it as
  `other` until the peer route there says otherwise.
- **The word list** in front of the model answers clear cases with no call and books nothing.

`tools/src/paid-calls.test.ts` holds that `safetyJudgeFromEnv` is handed a guard at every call, that `safetyGuard()` takes no argument, that a task never reaches it
and that no field keeps it. Nothing calls it yet: the call in the open path comes with the peer route.

## Whose plan

The backend holds each account's plan (`api.users.plan`; backend API spec, rule 174). It takes no intent to read, since a plan is not the person's data
and routines run with nobody connected, and no route writes it: a maintainer sets it in the database (`apps/api/README.md`), or, where billing is
open, the backend's sync from Stripe does (rule 177). What a plan gives is kept
where it is spent: the Sparks and the day's ceiling on the edge (`PLANS`, and `personPlan` in `account-spend.ts`), the storage in the backend (rule 79).

The account's object reads the plan when a session opens, while paid work runs every 5 minutes, and when the person's screen asks for the Sparks
(`sparks_get`) and the plan it holds is 10 seconds old or more (`apps/edge/src/plan-read.ts`), and keeps the last answer, so the ledger's checks stay
synchronous. The screen's answer waits for that read, within 5 seconds, so a plan bought a moment ago is the one it shows and the meter holds from then
on; such asks read at most once in 10 seconds, and not within a minute of a read that failed, so an outage adds no wait to each answer. A read that
fails changes nothing, so an outage drops nobody to Free. A plan never read counts as Free
and nothing is stored. An alarm with none read waits for one first, within 5 seconds, so a routine doesn't start on the wrong plan. A home account's
relay reads it for its gateway, and the Sylo on the computer reads it through the keeper for its own checks and meter.

`ADMIN_ACCOUNTS` still keeps the accounts it names on Max while they move to the backend.

`SPEND_TEST_ACCOUNTS` raises the day's ceiling of the test accounts it names to `SPEND_TEST_DAY_USD` (default $200, never above $1,000) and their week to seven such days, read in one place (`spendTestLimits`) by the ceiling and the plan the object hands its ledger. Only staging and a local edge honour it; production, a home and an unknown deployment ignore it in code and log that once. Metering, categories and per-feature caps are unchanged.

## What is stored, and where

In the account's own Durable Object, as numbers and the plan's name:

| Key | Holds | Kept |
|---|---|---|
| `plan.known` | the plan the backend last said, and when it said it | until the next read |
| `sparks.week` | the window's start, its dollars, its dollars by category for the person's own work (`by`) and its dollars by Hub app (`apps`) | the window; it starts over at the person's own 7-day renewal |
| `sparks.categories` | each UTC day's dollars and calls by category, and the latest day whose lines were said | the last 14 days |
| `hubapp.spend` | each UTC day's dollars and calls by Hub tool app (the app's id and two numbers), and the latest day whose lines were said: an app's today and the team's per-day line | the last 14 days |
| `hubapp.retell` | the end of the Sparks week an app booked in: the moment the devices must be told the apps' figures again (a number alone) | until the alarm reads it at that moment |
| `hubapp.caps` | the UTC day and, for each Hub tool app, how many AI calls, tasks, questions, pictures and clips it has used of its own day's caps | the day |

If the stored categories ever hold more than the week (a half-nanodollar tie that rounded the other way, or a damaged value), they are scaled down to
the week on read and on the next booking, and `sparksByCategory` takes any Spark still over back from the smallest fractions, so the rows add up to
`used` by construction. If the answer still cannot be encoded, `#tellSparks` sends the meter without the breakdown rather than nothing.

Every booking also says where the work came from: the person (no source), or a Hub tool app (its id). `AccountSpend.as(category)` hands a layer the person's own guard and `AccountSpend.booker(app)` a run's (a category at a time), each a guard whose
one `record` books the category, the day, the week and, for an app, its line in `hubapp.spend` (`apps/edge/src/hub-apps/spend.ts`), so what the work costs the
person's Sparks and the Sparks the app is shown to cost are one booking, with no second path to forget. An app's own AI calls (apps spec, rule 18) are booked as
`other`, and the tasks its calls started as `tasks` (or `browser`) by the source their run keeps; both are the app's. Nothing is a category of its own.
An added app's usage page (View usage on its Hub page, and the Hub apps rows under Settings > Sparks) shows them as Sparks (`sparksOf`, the one rate) for today and for "This week", the person's Sparks week, on the `hub` member of the
`apps` frame (client protocol, rule 837), told again shortly after the app's work was booked (calls of one second are one frame). The week starts over at the person's renewal with nothing booked at that moment, so the figure is told again then too: the first app booking in a window keeps the window's end in `hubapp.retell`
and asks for a wake at it, and the alarm's `hub-week` step reads `AccountSpend.retellDue()` (the one place a renewal is noticed) and announces the record again with the apps' figures at the new week, so a
connection that stays open does not keep last week's figure. The mark is a number in storage, so an object that was evicted or restarted since still tells. An account's record is sealed, so the alarm can
tell only while the keys are held (the idle tail after the person's last action); when it runs without them the mark stays and the devices already connected are told as soon as the keys come back
(`#unlock`, once the apps record is read again), never an alarm in the past.

In the **week**, the work of an app is the app's, whatever its kind: `record` adds the dollars to the window's `apps[app]` and not to `by[category]`, so the
window's total is `by` plus `apps` and nothing is counted twice or lost. `AccountSpend.split()` is the one place the week is shared out as whole Sparks: each category
and each app, fitted together to the Sparks used (`sparksSplit`), then the apps' lines added up as the `apps` row. The `sparks` answer's `breakdown` and `byApp` (client
protocol rule 933) and an app's `sparks.week` on the `hub` member of the `apps` frame (rule 837) are all read from it (`appSparks`), so the Hub page, the Hub apps row in
Settings and the week's total always agree. An app's `today` is the UTC day's dollars at the same rate, never above its week (a window begun in the middle of the day does
not hold the morning before it). The day's category lines for the team stay by the kind of work.

Two edges of that, both told plainly. An app past the 32nd of a window is booked under its category, so that app's page shows 0 for the week and for today while it spends
(its `today` is capped to a week that does not hold it); nothing is lost from the total. And a window begun before 1.261 held its apps' dollars under their categories, and
they stay there until the window renews (at most 7 days): the person's total and meter stay exact, but the Hub apps row, `byApp` and the Hub page's "this week" and "today"
read only the spend since this landed, so the page's figure drops for that one window (it had shown the last 7 UTC days since the per-app books). Nothing moves them
across: the per-app day log never recorded which category each booking went under, so there is nothing correct to take back out of `by`, and no transition code is kept.

Every paid layer a task reaches takes its guard from the run's own work (`apps/edge/src/run-work.ts`: the one object that also names the app for the Drive and the
caps), so no layer has to remember the app: the model, searches, pictures, clips, connected apps (one Composio client for each guard, so its catalogue cache spans
a task's commands, and the check of what a connected app's tool costs, booked through the run's `chat` guard) and the cloud box's seconds. The person's guard and a run's
are different types (`PersonGuard`, from `AccountSpend.as`, and `RunGuard`, from a `Booker`, which only `AccountSpend.booker(app)` makes, from the app a run's source
names), and the layers only a task reaches take a `RunGuard` or a `Booker`: the connected apps' client and the box's booking, so handing one the person's own does not
typecheck. The person's own books are a third type (`PersonBooker`, `AccountSpend.own`), not a `Booker`. The desks of pictures and clips take either, since turns and
routines use them too, and the model and the search take any guard; for those the check below holds that a task never names the door that hands out the person's.

The box's seconds are shared evenly among everything that keeps it up in the span booked, every one alike, and the box's own record is the only place that is read from
(`BoxLife`; `bookBox` shares what the record says). A holder is the browser (a task working in it or waiting on the person: always the person's, since a Hub app's task never
browses), each coding run, `sylo computer` call and job, each page read in it, and the tail the last hold left, each with its owner (the Hub app whose task made it, or the
person) and its own end. A read is a hold of its own for the 30 minutes its tail runs (the same reader's next read starts them again), and the tail after a hold is its hold's:
a computer call or a job that cold-starts the box leaves its tail to the app whose it was, and a hold that never said it ended is booked only up to its bound and leaves
its tail from there. Each holder is the app, not the run, because a read's tail and a job outlast the run that made them. Every change of who holds the box (a hold taken or
dropped, a lease that ends) books the span before it to the holders it had (`BoxLife` `#keep`), the span being split where a hold or a tail let go inside it, and all of it is in the object's
storage, so a restart changes nothing. A read shares the box with whatever else holds it for its whole 30 minutes (a read during an app's job is half the person's for those 30 minutes), and a task's end clears the reads
only when the task's free tail follows: while a hold still keeps the box up, a reader keeps its share. A hold past its bound lets go at that bound, told to the record at the
next change of it or the next alarm, whichever comes first, on a box seen running or watched to its exit: a box gone meanwhile, or one that could not be reached, is booked only up to when it was last seen, whichever write finds it, until it is reached again: a box found running then books the gap at that tick, to the holders it has then. A hold's tail on a box a task held in this start is the task's idle tail and is free, whoever's the hold. A box
nothing holds (the developer route's) is the person's.

## What a task cost: one number, written at the meter

A task has one cost, and it is decided where money is booked, not afterwards.
`AccountSpend.record` is the one boundary: the owner of a booking is the guard's task (`RunGuard.runId`, from `AccountSpend.booker(app, runId)`) or, for a shared guard
(`AccountSpend.shared`, the door the judges and gateway take), the task whose work is in scope (`inRun`, an `AsyncLocalStorage` scope, so a judge that runs for a task books
for it with no guard to remember). The one `record` then writes the week and category lines the usage page adds up and, in the same call, adds the same dollars to that
task's row (`spend.runs`, the newest 256 tasks). A task's chat is booked under Tasks (a person's under Chat). The two categories a task is made of, Tasks and Browser, cannot be named by
the person's own guard (`as` takes a `PersonCategory`), so no desk can book into them by accident; the desks that are not a task's book through a table (`deskCategory`): Ideas under the feed, the Brief and the Journal under Mepedia, a routine and the
same-act judge under Chat (and the latter, run for a task, the task's).

**The Feed's share.** What the Feed books under `feed` is mostly web-search fees (about a cent each) and the reader's model steps of its runs, so what bounds the share is how many
runs a day start and how many searches each makes (`packages/loop/src/feed-budget.ts`, `FeedPolicy`).
The Feed keeps `LEAN_POLICY`: three runs and 8 cents a day, about half the searches a run, three hours between
editions, and smaller ceilings for the opens' picks and the pulls. Work nobody waits on is the first to be small.

The cloud box's seconds are booked at the record: `BoxLife` keeps with each span the set of tasks that held it, and `bookBox` splits the browser group's share among them (a box held
before any task claimed it is the first task's). A span booked after the task ended, the box's last seconds or a call that was in flight when the person stopped it, is booked the same way
and tells the task (`host.costMoved(runId)`), whose record is made again from its row (`Runs.costMoved`, under the run lock, recomputed and never added), so a late booking cannot make the
page and the task disagree. `costOf(host, runId)` is the only source of `record.sparks`, of the `sparks` on `run_end` and `run_detail`, and of a helper's `run_update`; nothing is floored
or taken as the larger of two numbers. The idle tail of a box is no task's and is booked to none.

`tools/src/paid-calls.test.ts` holds the rest. It walks every method of the account's object that a task reaches, and fails any that hands out a guard or books through the
person's ledger unless it is in the short list of layers the walk does not enter (`PERSON_ONLY`, each with its reason; the ones with a `from` may be named only from the
methods listed, and the person's own work's guards may not be reached by a task at all). A guard is never kept in a field of the object, however it is made (`heldGuards`).
The layers a task's context holds that book the person's own way, held in a field, are listed by name with the method a task reaches them through (`TASK_PERSON_LAYERS`).

Not yet the app's, because the layer has no run to book as (they all stay under the person's ceiling; only the app's figure undercounts):

- the judges that read the person's answer to an approval card (booked as `chat`), driven by the person's own tap;
- the one call that reads your Sylo's last message after the person's plain yes (booked as `chat`), which is the person's own turn;
- call minutes (`phone` in a task's context): each dial needs the person's approval card;
- the embedding of a memory query (the memory desk is the account's, with one embedder);
- at home, the relay's gateway requests, which the gateway asks the account's ceiling for before each paid call.

No per-call rows are kept. A week begun before categories existed tells what it held beyond them as `other`, so the categories always add up.

## What the person sees

`sparks_get` with `breakdown: true` is answered with the window's Sparks by row, largest first, adding up to `used` exactly (rules 932 and
933), and from 1.261 with `byApp`, the Hub apps row made of its apps. The app shows it behind a tap on the balance on Plan & Sparks (`apps/app/src/features/settings/SparksUsageScreen.tsx`): the week's total, a
stacked bar in Mepedia's breakdown-bar style, and a list. The list's Hub apps row (named so it is not taken for Connected apps, the person's connected accounts) opens `SparksUsageAppsScreen.tsx`, each app with its Sparks and its share, opening its usage through `appUsageHref`. It holds no price.

At home the meter and its rows are the relay's: it tells the runtime its ledger after each booking (the home spec, rule 28), with the rows by category,
and the runtime takes the Hub apps' share out of the kinds their work was booked under, so the rows still add up to the relay's total. A picture the
computer makes again costs nothing there, as its own engine says (`transformUsd`).

## Storage past the plan

Storage kept past the plan's room is paid from a Sparks balance, not from the week. `AccountSpend` holds the balance (`sparks.balance`) beside the week and
the day, and `credit(id, sparks)` adds to it once per id, so a top-up that is told twice counts once. `StorageOverage` (`apps/edge/src/files/storage-overage.ts`)
samples what the person keeps about once a day (the Durable Object's alarm), and for the time since the last sample books the lesser of the last and the new
bytes past the plan (the total the Drive's bar reads, the backend's count with what only the object holds, less the plan's limit), at twice R2's price ($0.015 a GB-month, so 250000 Sparks a GB a day), with `AccountSpend.bookStorage`. `bookStorage` takes the balance only: it
is not in the day, the week or the category rows the week is read from, and shows as the `storage` line of the usage breakdown. What the balance cannot pay is
dropped, never kept as a debt, and a gap longer than 31 days counts as 31. After each change of the balance or the bytes the object tells the backend the room
the balance opens for a month (`put_storage_room`, backend API rule 176): the bytes past the plan it carries plus the backend's reserve while it carries any, and nothing
while it carries none (`toldOf`), so the backend's wall (rule 79) and the edge's (`used` at the plan and what the balance carries, `pastOf`) fall at the same total and an
account that pays for nothing keeps the reserve. Where this Sylo moves its documents into backend blobs (staging and local only, `files/docs-move.ts`) the backend is told so first (`put_storage_room docs`, rule 176) and its reserve falls from 756 MiB to 500 MiB (`STORAGE_RESERVE_BLOBS`): `StorageOverage.tellDocs` makes the told room again from the reserve that holds, so the two walls still agree. What is shown and booked is the total less the plan alone; the told room moves a wall and books nothing. The total the person reads counts a document, picture and thumbnail at its own, unpadded size wherever it is held, so the move into blobs changes neither the total, the bar, the Storage breakdown nor the bytes past the plan: the backend's count less what it counts of the move (the padded, sealed blobs, the tombstones they leave and the `artifact` catalog records, kept by `DocsBackend` in `files/doc-totals.ts` from the moment the backend took each) plus those own sizes (`shownUsed` in `files/files-desk.ts`), so a blob put and not yet verified is counted once. `StorageSample.used` is that shown total (the overage is taken from it, so no one pays for padding) and `StorageSample.backend` stays the backend's own count, which its wall tests; a save asks both (`refusesGrowth(sample, total, backend)`: the shown growth and the padded blob it will be). Every save to the Drive asks `refusesGrowth` (the same function as `held`) before it is sealed, so growth stops at the total the plan and the balance carry and not only at the backend's count, and a chat attachment is asked at twice its size when its first part comes, and again when it is read for what its two copies take (sealed sizes from `sealedBound` and `copyBound` in `file-record.ts`, taken from the sealing code's own header and tag per chunk), as it is kept twice. Nothing is ever deleted for want of room: a person past it reads, deletes and empties, and only growth waits. The Stripe top-up that fills the balance
is not here; it calls `credit`.

## What the team sees

One log line, `spend.category`, for each category and each UTC day that has ended, written once, on the day's first booking after it ended:
`{ day, category, micro_usd, usd, calls }`. It goes to Workers Logs and to the person's own record, as the day's `spend.day` and `spend.box` lines do.
Each ended day also makes one `hubapp.spend` line for each Hub tool app that spent, once: `{ day, app, micro_usd, usd, calls }`, where `app` is the app's id and
nothing else. It carries no id beyond what every log line of the object already carries, and no message, query, name, page or call content. Add the category by
`micro_usd` over those lines to see what each kind of work costs. The `safety` lines are the filter's checks of items other people sent (above): the team's alone.

## What is not booked here

- The shared news pool's embeddings (`apps/edge/src/news-pool.ts`): one pool for everyone, held to its own daily cap, not any account's Sparks.
- Creating a call voice at the line's provider (`apps/edge/src/call-voice.ts`): limited to three takes a day, priced in no rate.
- The sign-in email (`apps/api/src/auth/email.ts`): before there is an account, held by the send limits.
- Bandwidth and the container's disk and network: Sparks cover model, search, picture, phone, connector and browser-box time only. Storage past the plan is the one exception, booked from the balance (above).
