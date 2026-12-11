# mepedia-eval

`pnpm mepedia-eval` writes the pages of the seed bench with today's article writer and with the second one (`MEPEDIA_WRITER=2`), then holds the second to its gates.

The bench is the made-up history of a founder (Noor), her company, her colleagues and the places she lives in, read by the product's own import reader. Only made-up text
leaves the machine; never run it on a real pod's data.

## Run it

```sh
OPENROUTER_API_KEY=... pnpm mepedia-eval --runs 3 --reference <folder of Wikipedia articles>
```

- `--runs` repeats the whole bench; the report gives the means.
- `--reference` is a folder of real articles (`Limor_Fried.txt`, `Adafruit_Industries.txt`, `Trondheim.txt`, `Slow_television.txt`) that the blind judge compares the two writers' pages with. Keep it outside the repository. Without it the blind comparison is skipped and every other gate still runs.
- `--facts <file>` keeps the first reading of the history and reuses it, so a rerun spends on the writer and the judge only.
- `--pages "Noor|Kestrel Instruments"` limits the pages, `--no-old` skips today's writer, `--no-file` skips the filing stage, `--judge-model` changes the judge (default Claude Sonnet, another model family from the writer's), `--max-usd` stops the run at a spend, `--reaudit <earlier --out dir>` audits again the pages whose audit the judge could not finish, keeping the pages and the blind verdicts of that run. The exit code is 1 when a gate is missed or could not be measured.
- `--out` is where the report goes: `REPORT.md`, `results.json` and each run's articles under `run-N/old` and `run-N/new`.

## The gates

A gate is never relaxed to pass; the owner moved the support bar from 97% of all sentences to 90% of the factual ones on 2026-10-26, because 97% turned pages into lists of facts. When a gate fails, the writer is fixed.

1. **Support.** A judge labels each sentence of each page `s` (supported by the notes it cites, their dated quote or the passage around it), `p` (partly) or `u` (unsupported), and as `f` (factual) or `e` (exempt: a lead sentence that only sums up the body, a transition, framing, as on Wikipedia, which cites what is likely to be challenged). At least 90% of the factual sentences must be `s`. The share of all sentences, the earlier 97% bar, is reported beside it and gates nothing.
2. **Nothing invented.** No sentence states a specific (a date, name, surname, number, place, title) the notes contradict or do not hold.
3. **No section twice.**
4. **No talk about the notes** ("the notes say", "according to the records").
5. **The first sentence defines the subject** on every page.
6. **Naming.** At most 22% of the sentences open with the subject's name (pages of 8 sentences or more): Wikipedia's median over ten real biographies is 19.2% (6.7% to 38.5%) plus a margin. Naming the subject anywhere is reported beside it and gates nothing (Wikipedia's median is 52.0%). See `WIKIPEDIA.md` in the evidence folder.

The writer's support call runs on `CHECK_MODEL` (default `openai/gpt-oss-120b`, what staging runs), a model of another family than the writer's (DeepSeek) and than the judge's (Claude Sonnet), so the check, the draft and the judge do not agree by habit. `--no-old-audit` skips auditing today's writer; `--reaudit <dir> --reaudit-all` audits the pages of an earlier run again with the current judge.

The report also gives the share of blind wins against the reference, the cost of a page and the calls a page takes.

## Where the code is

- `bench.ts` reads the history and elects the pages with the product's own `electPages`.
- `refile.ts` is a stand-in for filing notes under their subjects; the product's own filing replaces it when it lands.
- `arms.ts` calls each writer, `audit.ts` is the support audit and the shape checks, `blind.ts` the blind judge.
