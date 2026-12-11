# Counts: what we count, and what we never do

Sylo counts how it is used, never who uses it. A count is a number under a name from a closed list: how many messages, how many tasks ended well, how
many accounts were active this week. A count is never about an account: the only rows that are about one thing (an anonymous monthly pseudonym, below) have
no account, user or device id anywhere in them, live at most one calendar month, and cannot be joined to a person or to the month before. Counts
are made on our own hosts (Cloudflare Workers Analytics Engine and our own Postgres) and read in our own dashboard (Metabase on Railway, behind
Cloudflare Access). No analytics SDK, script or call exists in any client, and nothing goes to a third party; the rail in `AGENTS.md` stands as
written.

## What is counted

Three kinds, each made at one place.

**Events from the edge Worker** (`apps/edge/src/analytics/`). One module builds every event, from a closed set of names whose fields are enums or
numbers: a field a caller could fill with text does not exist, so an id, an address, a word the person wrote, a shop or a page has nowhere to go
(the type refuses it, and `encode` drops any value outside its lists again at run time). Each event is one data point in the Worker's `COUNTS`
dataset: the event name as the index, then the plan, the kind of client, and the event's own one or two words, and a count (and for spend a number). A
turn's and a command's signals (below) have more words of their own, in the columns after the fifth.

| Event | Its words |
|---|---|
| `message_sent` | from the person, or from your Sylo (imports are not counted) |
| `task_started` | the kind: task, import, browser, coding |
| `task_ended` | done, failed or stopped |
| `spend_booked` | the Sparks category (`chat`, `tasks`, ...), and the dollars in hundredths of a cent |
| `connector_used` | the connector's catalogue name, or `other` |
| `payment_made_by_sylo` | the amount's bucket (under 10, 10 to 50, 50 to 200, 200 to 1000, 1000 and more, in the payment's own currency) and the currency code; never the shop, the page or the exact amount |
| `call_placed` | under an approval or under an envelope |
| `session_ended` | how long a connection lasted, in five buckets |
| `account_day` | one account's closed day, as three bands (below), and one row under a monthly pseudonym (below) |
| `turn_ended` | a finished chat turn: how it ended, why the model stopped, what answered it, and buckets of its steps, commands, failed commands, time and first word (below), with its cost in hundredths of a cent |
| `command_ended` | one command a turn, a task or a routine ran: its catalogue name or `other`, how it ended, its code or `other`, and a bucket of its time (below) |

The plan is the one the Sylo already knows (`unknown` when it has not read it yet). The client is the family of the `hello.client` name every client
already sends: app, store build, terminal or other. A device's platform is not sent to the edge; the backend knows it from device registration.

**Who was active, in the backend** (its commercial edition's `apps/api/src/commercial/counts/`, which the public copy leaves out; the open edition
notes no day and writes no totals). When a session is renewed, the backend notes the account's UTC day in `api.active_days`
(a primary key of account and day, at most one write per account per day in a process). That is content-free metadata that no route reads; the
hourly sweep deletes rows older than 35 days. Once a UTC day has ended and an hour has passed, a job turns the day into `api.daily_totals`: accounts,
sign-ups, daily, weekly and monthly active accounts, and paying accounts, each as a whole, by plan and by platform. Plan and platform are the
account's as the job runs, not as they were that day.

**Page views of the public website** (`apps/link`, `sylo.im/c`). A first-party, cookieless beacon: the path (from a fixed list, else `other`), the
referrer's domain alone, the campaign tags and a screen-size bucket. A visitor is counted once a day by the hash of a daily random salt, the address
and the browser's name; the salt lives in one Durable Object that deletes it when the UTC day ends, and the hash is written only as the data point's
index. Do-Not-Track, Global Privacy Control and robots write nothing. See `apps/link/README.md`.

The nightly job also pulls the day's events and page views out of Analytics Engine through its SQL API, with a read-only token, into the same
`api.daily_totals`, so the dashboard has one source.

### A turn's and a command's signals

So the team can see how turns and commands go for everyone, with no word and no id, each finished chat turn writes one `turn_ended` and each command one
`command_ended`. Every column is a word of a closed list or a bucket; the type has no field for text, and `encode` drops a value outside its list. No loop mode is
named: there is one loop.

| `turn_ended` column | Values |
|---|---|
| outcome (`blob3`) | the loop's own: `done`, `stopped`, `step_cap`, `cost_ceiling`, `failed`, `yielded`, `paused` |
| stop (`blob4`) | why the model's last reply stopped, as pi says it: `stop`, `toolUse`, `length`, `error`, `aborted`; `none` with no reply, `other` for a new word |
| model (`blob5`) | `deepseek-v4.1-flash` or `gpt-oss-120b` (the family of Sylo's turn model), `own` (the person's own model is set), `uncensored` (a chat fixed to it), `other` |
| steps (`blob6`) | model calls: `0`, `1`, `2-3`, `4-7`, `8-15`, `16+` |
| commands (`blob7`) | commands that ran: `0`, `1`, `2-3`, `4-7`, `8+` |
| failed (`blob8`) | commands refused or errored: `0`, `1`, `2-3`, `4-7`, `8+` |
| duration (`blob9`) | the whole turn: `<2s`, `2-5s`, `5-15s`, `15-60s`, `1-5m`, `5m+` |
| first (`blob10`) | from the person's message to the first word or status shown: `<1s`, `1-3s`, `3-10s`, `10s+`, or `none` when the turn showed none first (a turn no message started, or one whose messages had no first line) |
| cost (`double2`) | dollars in hundredths of a cent, as `spend_booked` books them (the same money is booked there too: don't add the two) |

| `command_ended` column | Values |
|---|---|
| command (`blob3`) | the name as the catalogue spells it (`note add`, or the namespace alone when the action was not one of its own), from every command any command line offers in any deployment, account or capability (`catalogueCommands`); `other` for anything else, a person's Hub app included. Never the line, a flag or a value |
| outcome (`blob4`) | `ran`, `help`, `error`, `refused`, `card` |
| code (`blob5`) | the commands spec's error codes, the loop's own (`still_running`, `interrupted`, `already_made`, `expired`), `none` when it ended without one, `other` for a handler's own |
| duration (`blob6`) | `<100ms`, `100ms-1s`, `1-5s`, `5-30s`, `30s+` |

Analytics Engine takes at most 250 data points in one invocation, and one alarm of a long task can run hundreds of commands beside the events that must not be
lost (a task's end, a spend, a closed day). So an account's object writes at most 50 `command_ended` points in any 15 minutes, one budget for all its turns, tasks
and routines: an alarm runs at most 15 minutes, so one invocation spans at most two windows, 100 command points, and leaves 150 for every other event. A command past
the budget is held, by its words alone and counted, in the object's own storage (as the account's day is, so hibernation and eviction keep it), and written once
the window has turned, at the object's next command, turn end or alarm, as one point whose `double1` is how many it stands for: a sum of
`_sample_interval * double1` is every command, by name, outcome, code and time. Held commands are written only within a later window's budget, and nothing about
them but the closed words and a number is kept. What can still be lost: commands held by an account that never comes back (they wait in its storage), a kind past
the 512 held at once, and a count whose storage write fails.

Both stay in Analytics Engine, where HQ reads them with its read-only token: the nightly pull leaves them out of `api.daily_totals` (it selects the first five
columns only, and a command's name has a space a dimension cannot hold).

### An account's day, in bands

Each account's own object keeps its day as numbers alone in its own storage: the UTC day, the messages the person sent, the tasks begun and ended, the
spend and which catalogue connectors were used. The first count of a later day closes the day before and writes one `account_day`, so an account that
stops using Sylo writes nothing more (its last day stays in its own storage). The event's band point carries three bands and nothing else (no plan, no client) and no id and no date
(the point's own time says when):

| Band | Values |
|---|---|
| spend | `0`, `<1c`, `1-10c`, `10-50c`, `50-200c`, `200-1000c`, `1000c+` (cents) |
| messages the person sent | `0`, `1-5`, `6-20`, `21-100`, `100+` |
| tasks begun | `0`, `1-2`, `3-10`, `10+` |

The nightly pull turns them into accounts per band per day (`account_day` with `spend_band:`, `messages_band:` and `tasks_band:` cells), and
`spend_usd_e4` also by `plan:`, so cost per plan stands beside revenue per plan. Exact amounts are in no stored cell, only bands and counts.

### Rows under a monthly pseudonym

The same closed day also writes one row whose index is a **pseudonym**: 128 random bits (`crypto.getRandomValues`) made by the account's own object, kept
in its own storage, and replaced on the first of every UTC month. It is derived from nothing (not the account id, not a key, not a time), is never sent to
the backend as anything but a row's index, never logged, and never written beside another identifier: only `apps/edge/src/analytics/` reads it, and
`tools/src/counts-boundary.test.ts` holds that no other edge file even names it. The row has the day's one active day, messages sent, tasks started and
ended, the spend to the cent and the number of distinct connectors, and nothing else: no plan, platform, signup date, country or storage (storage is keyed
by user in the backend, and joining it would need a mapping, so plan and storage stay distributions).

The nightly pull adds each day's rows to `api.account_months (month, pseudonym, active_days, messages, tasks_started, tasks_ended, spend_cents,
connectors)`, one row per pseudonym and month. The table has no user column and no foreign key, so nothing links a pseudonym to an account, and a pseudonym
of one month shares nothing with the next. The day is added to the month it is written in (a day that closes after the month turned is written under the new
month's pseudonym), `connectors` adds up each day's distinct connectors, and months older than 13 are forgotten by the hourly sweep. The dashboard reads only
the view `api.account_months_shown`, which returns nothing for a month with fewer than 20 pseudonyms and cuts a pseudonym to its first 8 hex characters.

With very few accounts an unusually heavy row could still be guessed by someone who already knows who uses Sylo most; the 20 floor and the monthly rotation
are the mitigations, and the dashboard shows these rows for no longer than a month at a time.

### Depth from the backend's own tables

The nightly job also counts, inside the backend, from tables it already holds. Every query returns a count per group and the job writes only aggregates:

- **Storage** (`storage_accounts`, `storage_bytes`): each account's stored bytes are summed inside one statement (the quota's own count) and what comes back is
  accounts per band (`<10mb`, `10-100mb`, `100mb-1gb`, `1-10gb`, `10gb+`), whole (`band:`) and by plan (`plan:<plan>/band:<band>`), with the floor. With fewer
  than 20 accounts in all, nothing, the total included.
- **Retention** (`retention_active`, `retention_cohort_size`): weekly sign-up cohorts (the ISO week's Monday, in the row's `day`) by weeks since sign-up
  (`week:<n>`), read from `api.active_days` (35 days) joined to the sign-up time. A week is written the night after it ends and never rewritten, so week 12
  accumulates with no per-account history kept past 35 days. N-day retention for days 1, 7 and 30 (`retention_dN_size`, `retention_dN_active`) pools seven
  days of sign-ups under each end day, as far back as the window allows.
- **Activation** (`activation_signups`, `activation_active`, and `activation_week_*`): of the sign-ups of a day, or of an ISO week, how many were active on a later
  day within 7 days, written once the 7 days are over.
- **Paying** (`paying_new_week`, `paying_churned_week`): accounts whose first paid invoice fell in the week, and accounts that paid once, hold nothing now and whose
  last period ended in it. Net is their difference, read where both are shown.
- **Revenue** (`mrr_cents`): paying accounts by plan times the plan's price, from the one table of prices (`PLAN_PRICE_CENTS`, which the Stripe setup also uses);
  written only with 20 paying accounts or more (below that nothing is written and the dashboard shows nothing: revenue under 20 payers is read in Stripe), and a plan's share only when its own accounts clear the floor.
- **Stickiness** is DAU over MAU, read by the dashboard from `dau` and `mau`.

For a cohort, a day's or a week's sign-ups, both numbers (the group and those of it who came back) must be at least 20: the pair is written whole or not at all.
A small product shows no cohort cell until its cohorts are that big; the pooled N-day rows and the weekly activation are what a small one has first.

## The floor

A number a group is too small to hide in is not shown. Every dimension cell (a plan, a platform, a connector, a path, a referrer) with fewer than 20
in it is folded into `<kind>:other` before it is written to `api.daily_totals`; when the folded sum is itself under 20 it is dropped. The table holds
only a day, a metric, a dimension and a number, never an id. The wholes (a day's total) are not cells and are kept, except the storage total, which is written only with 20 accounts or more. The same 20 holds for every
dimension above (bands, cohorts, activation, paying flow, a plan's revenue), and a month of account rows under 20 pseudonyms is hidden by its view.

## What never happens

- No event or row carries a user id, account id, email, device id, address, message text, merchant, the address of a person's page or any content. The one
  random id that is written, the monthly pseudonym, is made by nothing about the account and is gone after a month.
- No exact per-account amount is stored with an identity of any kind: a distribution cell is a count of accounts in a band. A row under a pseudonym has its spend to
  the cent and nothing that says whose it is.
- No client calls any of it: `tools/src/counts-boundary.test.ts` holds that `apps/app`, `apps/desktop` and the terminal client carry no analytics call or
  script, that Analytics Engine is written only in `apps/edge/src/analytics/counts.ts` and its binding read only by the cloud's services.
- A self-hosted Sylo sends nothing: the capability is a field of `Services`, `counts`, which a home fills with `notHere("home")`, and the `COUNTS` binding is
  cloud-only ([`home.md`](home.md)).
- Nothing is sent to a third party. Logs stay content-free, and no paid call is added.
- The dashboard's database role, `counts_reader`, can read `api.daily_totals` and the floor view `api.account_months_shown`, no table, and can write nothing
  ([`docs/ops/counts-dashboard.md`](../ops/counts-dashboard.md)).
- The Dash pod app's keyed totals endpoint (`dash-api.sylo.im`, the gate's second listener) reads `api.daily_totals` as its own role, `counts_app`, which can read that one table and
  nothing else, and answers only rows of it; a person gets a key after their own sign-in and the key is checked on every request (same document).

## Release events

The Dash app's release timeline reads release events (a job, a state, a commit, a PR number, a short failure summary) that one pushing job sends to the gate. They are ops records
about the pipeline, not counts of people: they hold no account, email, message text or user data, live in their own schema (`ops`, which `counts_app` and `counts_reader` cannot read and whose role
cannot read `api`), are refused by the gate when a title or summary looks like a secret, and are kept 30 days ([`docs/ops/counts-dashboard.md`](../ops/counts-dashboard.md), "The release timeline").

## Where it is configured

- The edge's `COUNTS` binding and its datasets (`sylo_counts_staging`, `sylo_counts`) are in `apps/edge/wrangler.jsonc`; the link Worker's `VIEWS`
  binding and its datasets (`sylo_views_staging`, `sylo_views`) are in `apps/link/wrangler.jsonc`.
- The backend's commercial edition pulls them with `COUNTS_ANALYTICS_TOKEN` (an Account Analytics read token), `COUNTS_EVENTS_DATASET`,
  `COUNTS_VIEWS_DATASET` and the existing `CLOUDFLARE_ACCOUNT_ID`. Unset, only the account totals are written.
