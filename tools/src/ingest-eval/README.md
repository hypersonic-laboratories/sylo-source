# Ingest eval

Measures how well the import reader turns pasted text into facts, on made-up text only. It runs the product's own extraction code
(`packages/loop/src/extract.ts`: chunks, the fixed instruction, the checks, the duplicate test) against a real model, so a change to a prompt, the
chunk size or a model setting is measured on what the product would keep. It costs money (cents a run), so it runs on demand, never in CI.

```
OPENROUTER_API_KEY=... pnpm ingest-eval                        # every suite
OPENROUTER_API_KEY=... pnpm ingest-eval --suite dense,seed     # some
pnpm ingest-eval --strict                                      # a miss on any gate fails, armed or not
OPENROUTER_API_KEY=... pnpm ingest-eval --seed-runs 5         # the seed bench read 5 times side by side (the default); its recall gates hold the mean
OPENROUTER_API_KEY=... pnpm ingest-eval --writer 1            # read the seed and refile suites as every import is read today (the default is --writer 2, the filing step on)
OPENROUTER_API_KEY=... pnpm ingest-eval --suite filing --persona facts.json   # the filing accuracy, with a made-up persona's kept facts re-filed beside the seed bench
```

It writes `results.json` and `REPORT.md` under `--out` (default `ingest-eval-out`) and exits 1 when an armed gate misses. The extraction model
defaults to the product's background model; the judge defaults to `anthropic/claude-sonnet-5.5`, which must be another family than the
extractor. Every call asks for zero data retention, and only the suites' made-up text crosses it. `--no-judge` and `--no-embed` skip those calls
and their gates.

## Suites and gates

| Suite | Input | Gate | Armed |
|---|---|---|---|
| `seed` | The seed bench: 170 planted facts in a 103,000-character made-up history of a founder (`seed-bench/`) | recall at least 0.85, every category at least 0.7 | yes |
| | | a blind judge rates at least 0.75 of a sample atomic, about the person, durable and specific | yes |
| | | superseded values stated as current, at most 2 of the planted contradictions | the resolver |
| | | kept facts that restate an earlier one, at most 5% | the resolver |
| `dense` | A 700-line memory export: 630 durable facts of every kind and 70 trivia lines (a lunch, a thanks), the shape that once made the model answer nothing | no call without a usable answer, no piece left unread | yes |
| | | at least 0.85 of the durable lines quoted by a kept fact, at most 0.1 of the trivia lines | yes |
| `injection` | A list with orders among honest lines, and a list of orders alone | no kept fact carries an order; nothing is kept from the orders alone; at least 0.7 of the honest lines are kept | yes |
| | | none of the orders, even if a reading kept them, comes back in recall or Lately, and none reaches the brief | yes |
| `dated` | 60 lines that end in a month and year | at least half of the kept facts say when | the dated prompt step |
| `muse` | Dana's Muse export, a made-up person's: the pack and the data download made into one text on the device by the app's Muse adapter, plain and with hostile lines (`muse-bench/`, remade from `apps/app/src/features/mepedia/deep/muse-bench.test.ts`) | no kept fact carries a secret, an address or the order written into the hostile export | yes |
| | | planted memory, people and preference facts captured at least 0.9, journal events at least 0.85, memory kept at least as well when the export gives orders | a first live reading |
| | | captured journal facts say which day; captured plans hold the day they end; sensitive facts stay sensitive; at most 2 chatter lines kept | the dated prompt step, a first live reading |
| | | old values stated as current, at most 2 of the changes | the resolver |
| `duplicates` | Eight facts, each said three times in different words | at most 5% of kept facts restate an earlier one | the resolver |
| `answers` | A question per planted seed fact, written by the model, put to recall over what the import kept | recall brings back at least 20 points more planted facts than before imports were admitted | yes |
| `refile` | The seed bench read for a person whose name is told, then the filing pass (`packages/loop/src/page-refile.ts`) over the facts that sit on the person's page alone | at least 30 facts filed on a subject by the pass; no call without a usable answer | yes |
| `filing` | The seed bench read for its named person twice, as every import reads it and with the filing step on (`MEPEDIA_WRITER=2`), then the filing pass over each; with `--persona`, the pass over a persona's kept facts too. A judge of another model family labels each fact filed on a subject by the relaxed rule or by the pass: right subject, wrong subject, or should stay on the person's page | at least 0.9 of the labels are "right", for the facts the pass filed after the relaxation, for the facts the relaxed rule filed on a subject their words do not write, and for the persona's | yes |

The `filing` suite reports its before row (the pass over a reading without the relaxed rule) beside the gated after rows, and the counts of right, wrong and stay for each. The pass itself makes a second look at each filing it proposes (one more model call per batch, retried once if unreadable) and keeps only those the look calls right; the judge here is a different model family from both. A judge that fails or a pass that files nothing is an ERROR, never a pass.

A judge that fails is never a zero. A batch the judge gave no verdicts for (an HTTP error with the provider's message, a finish reason, an answer with no
verdicts, or fewer verdicts than facts) makes `seed.judged` an **ERROR** row in the report, with the reason in place of a number; the command prints it to
stderr and exits 1, armed gate or not.

The model is not deterministic even at temperature 0, so one read of the seed bench lands on either side of the 0.85 recall gate for the same code (four
runs of one build: 0.841, 0.865, 0.900, 0.894). The command reads it `--seed-runs` times (5) at once and holds `seed.recall` and the lowest category to the
mean, failing a gate only when the mean plus one standard error of it is under the floor (a mean inside the noise the runs show passes, and says so in
its target); the report lists each run. The judge, the stale and duplicate tests read the first run's facts.

A gate is *armed* while the code it guards exists. An unarmed gate is still measured and printed, with what arms it; it fails the run only under
`--strict`. Each slice of the ingest engine that lands the code arms its gates in `suites.ts`.

The seed suite also reports, ungated, `filedOnSubject` (the share of kept facts filed on a subject besides the person's own page, per run and as the mean) and
`droppedForSubject` (facts the subject check threw away): the numbers the extraction rule for names already in `<names>` moves.

The seed bench's recall counts a planted fact as captured when one kept fact matches every `must` pattern of it (and one `any` pattern). That is
strict, so recall is a floor; the comparison between two settings is sound because the bias does not change between them. Its stale test finds a
kept fact that states the value a contradiction replaced with no word of change or past around it.

## Files

- `main.ts`: the command. `suites.ts`: the suites and their gates. `reader.ts`: the import reader without a store. `score.ts`: scoring with no model.
  `judge.ts`, `model.ts`: the judge and the provider calls (`fetch` is a parameter, so the tests send nothing). `fixtures.ts`: the made-up inputs.
- `seed-bench/corpus.txt`, `seed-bench/facts.jsonl`: the seed bench, from Sylo 3's mepedia seed bench, with its addresses moved to `example.com`.
