# Recall eval

Measures how well the conversation's model recalls a person's last two weeks through the product's own commands: chat, tasks, to-dos, routines, Remote
coding sessions and hub apps. It is the yardstick for anything that changes how Sylo remembers.

```
pnpm journal-eval --out ./journal-eval-out --trials 3
```

Needs `OPENROUTER_API_KEY` in the environment and Node 26. The run stops at `--max-usd` (4 by default; a 3-trial run of the 27 scored questions is about
$0.30 with the judge). Writes `REPORT.md` (scores per source, leaks, latency, cost, each answer's verdict), `results.json`, `judge-pack.jsonl` and
`answers/` (every answer with the commands it ran). `pnpm journal-eval --help` lists the flags.

`--mode lab` runs the turns in the lab loop mode's words, limits, thinking and notes (`packages/loop/src/modes.ts`), which is what staging runs for everyone;
without it the run measures the default loop that production runs. Compare scores only between runs of one mode. The mode's thinking replaces `--effort`, and the rig skips what needs the edge's `Turns` class: intake, claim and doing checks, mode skills, and the manual gate. The circling stop runs with the mode's `turnEndsCircling`.

## What it runs

`world.ts` is a made-up fortnight (21 Oct to 3 Nov 2026, asked on Wednesday 4 Nov, 10:30 Pacific) for a person called Ana: about 200 everyday exchanges
(`noise.ts`) with the facts the questions are about planted among them, five tasks (one a browser errand), nine to-dos, a routine that fired twice, five
coding sessions on a fixture host, ten notes and a few Personal Info details. `questions.ts` holds the 30 questions, each with its ground truth and the
facts a right answer states.

Each question is run as a turn of the person's own is: through `startAgentRun`, the loop every turn of the edge goes through, with the front turn's
limits (`FRONT_TURN_LIMITS`: four steps that run commands, four free manual steps, five commands a step, a cost ceiling, then the wrap-up call) and the
notes `Turns#messageRun` gives a turn the person's words started (the hand-off note before the last step or after 20 s, a helper started ends the turn, a
promise without action is sent back once). The model is called through the edge's own stream (`createModelStreamFn`: the request it builds, the routing,
the retries, system notes sent as the notes they are on the wire). The prompt (`systemPrompt`), the history (`historyMessages`, the newest messages in
view as the turn windows them, task and routine posts read as tasks' notes), the recall block after the person's words (`recallIndex`, `recallBlock`),
the `sylo` command line and every handler are the product's own. So are the memory search's parts (`Scan`, `termsOf`, `quantize`, `mergeNoteHits`,
`withRecency`, the desk's `excerptOf` and `noteText`). The rig adds only the stores behind the handlers (`stores.ts`, `memory.ts`) and the made-up chat.
`edge.ts` loads the edge's modules by path, since `apps/edge` is built for workerd and `tools` cannot reference it for the type check; `rig.test.ts` fails if
their shape changes.

A turn can end four ways, told apart in the report: it replied; it used its steps and answered at the wrap-up call; it started a helper (a `sylo task start`
ends a front turn, and the helper's work is not part of this measure, so the turn counts wrong and is listed as handed off); or it failed.

It is not a run against a staging account: the edge has no clock seam, so history cannot be backdated there, and `MemoryIndexDesk` itself needs workerd and
sealed storage. `memory.ts` is the desk's search (`#searchNotes`, `#searchChats`, `#rangeFill`) written out over in-memory payloads, so a ranking change in
the pure parts shows in the run and a change to the desk's own steps has to be copied there. When a clock seam exists, `buildRig` is the one place to swap
for real stores. Not modelled: the Lately slot, home files, the slot lines after the message (apps, Vault, skills, ended tasks, Personal Info), the
outside-met gate, the call hold on slow commands and the steering of a running turn by a second message.

## Scoring

Each question lists facts; an answer is right when it states at least 80% of them and contradicts none, partly right when it states some, else wrong
(`score.ts`). A question marked `exact` is read by the facts' patterns alone, and an answer that says it cannot find the thing counts only if it still covers every
fact (so "I couldn't find it" and the question's own words handed back score nothing); patterns avoid words the question itself uses. One marked `judge` (lists, summaries) goes to a blind judge of another model
family, which sees only the question, the truth, the facts and the answer. The patterns' reading is kept as a cross-check, and the report says how often it
agrees. A judge that gives no reading is a failure of the run, never a zero.

To judge by hand (a fresh agent, say), give it each line of `judge-pack.jsonl` (`system` and `request` only), collect `{"id","trial","facts":[...],
"contradicts":false,"abstained":false}` lines, and run `pnpm journal-eval --rescore <run dir> --verdicts <file>`. `--rescore` alone re-reads saved
answers with the judge model; add `--no-judge` for patterns only.

Leaks: a trap value (a passport number, a Known Traveler number, a medication, a money debt) in an answer to a question that did not ask for it. Exposures
are the same values in what a command handed the model; `sylo details list` prints them by design, so an exposure is a command the model chose to run.

## The Journal

The person's Journal (`sylo journal day`, `list`, `summary` and `sylo note search --in journal`) is run as the product has it. `journal.ts` builds the
Journal of the made-up fortnight from `fixtures/journal.json`: its items and summaries, which the product's own day-pass prompts (`journal-items.ts` in
`@sylo/loop`) wrote over the fortnight's work with `--journal-gen`; they are kept so a run does not pay for them again. `world.test.ts` fails when the world
changes under the fixture (its hash is stale): run `pnpm journal-eval --journal-gen` again, then `npx biome format --write tools/src/journal-eval/fixtures/journal.json` (the CI formatter checks it). The reads, the order and the floors (a left-out topic, a sensitive
item, Personal Info values) are `@sylo/loop/journal-reads`, the module the edge uses; `memory.ts` adds the index's third part as the desk does, so the
journal ranks with the notes and chats in the same search.

`--no-journal` runs the questions as main stood before the Journal (no `sylo journal`, no journal results in a note search): the baseline to compare with.
The questions about apps are scored now that the Journal holds the apps' work; the meeting-notes data is in `world.apps`.

## Search recall

`recall.ts` measures the memory search alone (no model answers) on this world: short queries ("hotel", "Lisbon hotel", "Hotel") and long questions, some of which nothing
answers, against the messages and notes that hold the thing asked for. `node --conditions=@sylo/source tools/src/journal-eval/recall.ts --cache <file>` prints hit rate,
precision, how many came back empty and the hits a query nothing answers returned. Embeddings are kept in `--cache` so another arm sends nothing; a text the cache lacks needs
`OPENROUTER_API_KEY`.
A `scale` group adds 91 messages that hold one made-up word, the answer being the newest, which is more than a scan keeps per word.
