# loop

Your Sylo's loop: the turns that answer the person, the tasks that work beside them, and the words the model reads. It is built on pi's
`Agent` (`@earendil-works/pi-agent-core`) and one tool, the `sylo` command line (`packages/cli`). It runs on Workers and Node, and the edge's
Durable Object (`apps/edge/src/sylo.ts`) hosts it, giving it the model, the stores, the clock and the alarms.

Most of this package's files are work the loop carries around its turns (memory, the Feed, pages, attachments, the journal), and each opens
with what it is. This README covers the loop itself and how to change the way your Sylo behaves. Read
[Changing how your Sylo behaves](#changing-how-your-sylo-behaves) before your first change to a prompt, a note or a hook.

## How a message becomes a reply

- **The front turn** (`src/turns.ts`): messages that arrive close together make one turn; one that arrives while the turn works steers it,
  read at its next step. Turns are durable: the host's alarms drive them in slices, and a checkpoint after every step lets a restart carry one on.
- **One pi Agent per turn or task** (`src/agent-run.ts`): the model through the stream function the host gives, the `sylo` tool
  (`src/sylo-tool.ts`), replies streamed to the person (`src/reply.ts`), a step cap that ends in one wrap-up call, a cost ceiling, and a stop
  that reaches whatever is in flight. Between steps it takes steering and the loop's notes.
- **What the model reads:** the system prompt (`src/prompt.ts`), built from the texts in `prompt/` with what changes least first, so a
  provider's prefix cache keeps it; the transcript as messages (`src/history.ts`), text only, so earlier turns replay without their commands;
  and command results cut to fit (`src/context-fit.ts`, and `src/browser-context.ts` for a browser task's pages).
- **What the person sees while it works:** each command as a step in plain words (`src/steps.ts`).

## Tasks: the workers beside the conversation

- **Starting one:** the conversation runs `sylo task start`, which returns at once. A task (`src/runs.ts`) is its own Agent with its own
  checkpoint, as many at once as the person chose (32 unless they chose another number), run in slices in the host's alarms. It gets the person's words as they wrote them and the brief the turn
  wrote; a plain task reads the chat it started in too.
  The conversation's turns and the tasks are driven in one alarm, so they share what Cloudflare counts per invocation: the edge's `limits.subrequests`
  (`apps/edge/wrangler.jsonc`) is held above what the most tasks at once can make in one alarm (`tools/src/edge-limits.test.ts`), or a spent count would fail the
  person's own reply along with the tasks.
- **Telling it more:** `sylo task steer` posts words to the task's mail, which it reads at its next step; they show among its steps where it
  read them. A task that ends before reading them leaves a line in the thread saying so, so "passed on" never turns into words that
  vanished. A short reply to the one task waiting on a question goes straight to that task.
- **What comes back:** a task never texts the person. Its result waits for a turn of the conversation (`src/task-report.ts`), which tells them
  in its own voice. One voice, so nothing is said twice.
- **Browser tasks** drive the browser box (`apps/browser`) through `sylo browser`. How a page behaves under a click, a fill or a picture is
  the box's, not the model's.

## The words: `prompt/`

- `core.md`, `commands.md`, then the place's own text: `conversation.md` (the chat turn), `task.md` and `browser.md`; `reactions.md` says
  when to react. `home/` holds the seed home files (`SOUL.md` and the rest), `making/` the guides for making a skill, a soul or an app,
  `skills/` the built-in skills, and `uncensored.md` the words an Uncensored chat swaps in.
- The Markdown is generated into `src/prompt-text.ts` by `pnpm --filter @sylo/loop prompt:text`. Never edit that file by hand; after a rebase
  that touches `prompt/`, regenerate it rather than merging it.
- **The prefix rail:** the system prompt and the tools stay within 9,000 tokens at their largest (`PREFIX_LIMIT` in `src/prompt.ts`, measured by
  `src/prompt-measure.ts`, run by `pnpm prompt:measure`, with the prompts it measures in `src/__snapshots__/`). A new line moves or trims another.
  Detail that one command needs goes in its help page or in what it answers, where the model reads it when it needs it.

## One loop

Every account on every deployment runs this one loop: there is no mode, variant or per-account switch, so a change here is a change for
everyone ([`docs/architecture/README.md`](../../docs/architecture/README.md), "The one loop").

## Changing how your Sylo behaves

When your Sylo gets something wrong, the fix is a general rule, never instructions for one site or one prompt. A rule written for a site goes
stale when the site changes, is wrong on the next site, and teaches the model to follow a script instead of reading the page in front of it.
The loop is meant to work on any page and any problem, so every fix has to hold on pages nobody tested.

1. **Read what it did before changing anything.** Run the failing prompt with a trace (the bench's `--traces`,
   [`tools/src/bench/README.md`](../../tools/src/bench/README.md)): every command, its flags and what came back. The cause is often not where
   the reply looks wrong. Booking tasks that ran for ten minutes looked like trouble with an airline's forms; the traces showed the turn's
   brief had widened "book me" into a price study. Calendars that a task couldn't read looked like a font problem; the box's card-number rule
   was blacking out a run of day numbers.
2. **Name the cause in general terms.** Not "the flights site's rows won't click" but "an element that takes no clicks by design, beside the
   row a click lands on". Not "it went to the airline's own site" but "the brief asked for more than they did".
3. **Fix it where it lives:**
   - **How pages behave** (a click, a cover, a field, what a picture blacks out) is the browser box's, in `apps/browser` and its spec: one fix
     for every site, tested on fixtures of the shape, not of the site.
   - **When the model is told something** (once, a minute into a task the person waits on; a turn that only peeks at its worker ends) is
     the loop's: a small hook in `agent-run.ts`, `runs.ts` or `turns.ts`.
   - **Judgment** (how far to go, when to ask, whose choice a shop is) is the prompt's: a short rule that is true on any site and for any
     job. "Their words set how far you go" holds everywhere; "on airline sites, stop at the passenger form" holds on one kind of site, until it
     changes.
   - **What one command needs** goes in its help page or in what it answers (a refusal's hint says what to do next), not in the prefix.
4. **Name no site, address or click path** in a prompt, a guide or a note, examples included: a site an example names is where the model goes.
5. **Keep the rails.** A fix never loosens a guard to get a pass: approvals, the card and secret rules, the prompt rail and the hard rails in
   [`AGENTS.md`](../../AGENTS.md) hold. A rule that guards the person's money, data or approvals stays in code, or in the prefix where code
   can't enforce it.
6. **Measure it.** Bench the prompts that failed and a sample that passed, several trials each, against the run before. Never rewrite a
   failing bench prompt so it passes: add a new prompt beside it. A batch whose model calls failed partway is void, so check the edges' logs
   for errors before reading a score.

## Trying a change

- **Tests:** `src/testing.ts` has doubles for Node and workerd alike: a scripted model that streams pi's events, a transcript and queue in
  memory, and commands. Behaviour that goes
  through the Durable Object is tested in `apps/edge`. `pnpm test:changed` runs what your branch reaches.
- **Words:** after editing `prompt/`, run `pnpm --filter @sylo/loop prompt:text`, then `pnpm prompt:measure`.
- **Locally:** the edge (`pnpm dev`) with a model key of your own, the browser box for browser tasks, and the terminal client or the app
  signed in with a dev token ([`README.md`](../../README.md)). Every deployment and every local account runs the one loop; nothing in an environment chooses another.
  `wrangler dev` reloads on every edit, which restarts a running turn: don't edit while a trial or a bench runs on that edge.
- **The bench:** [`tools/src/bench/README.md`](../../tools/src/bench/README.md) runs prompts on local edges, with
  a box with `--box-env`, keeping traces with `--traces`.
