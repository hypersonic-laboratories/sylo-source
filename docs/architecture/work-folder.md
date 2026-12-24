# The work folder

What the work did is kept somewhere the model can read it again, so a cut is never a loss. The loop keeps its work (`loop-history.md`), so a result cut for context is kept here whole.

## What is kept

One folder per chat (a thread, or the main thread), in the sealed checkpoint store beside `work/<thread>`: an index `folder/<thread>` (`folder:main` for none) of `{id, kind, work, chars, time, floorAt?, title?}` and one body per file `folder/<thread>/<id>`.

- **A result** (`kind: "result"`, id `w` and nine lowercase letters or digits): the text of a command result of more than 2,000 characters, kept before the command line limits it. The model reads `[whole result kept as work/<id>, N characters]` first, then the text (up to 16,000 characters and the action's cap) or its first 8,000 and `[showed S of N characters; read on with sylo task read --id work/<id> --offset S]`. The header is written once, at answer time, and never rewritten, so a cached prefix never moves. Browser and `files` actions are the only ones that reach 16,000.
- **A long list or object is told by its shape.** A kept result of more than 20,000 characters that is JSON (a list or an object), one JSON value a line, or a numbered or bulleted list as the connectors write one (`packages/cli/src/result-shape.ts`) is not shown: after the header the model reads a short note and the exact command that reads what it needs, `sylo task read --id work/<id> --items 1-20 --fields subject,from,date`. A list is told by its count, its field names and its first item or two cut short. An object is told field by field: a short value whole (a page token, an error), a long one by what it holds and its size, each list by its count; `--fields` alone reads the object's own fields, and `--list` names which of its lists `--items` reads. Measured on 100 mail-like items (`result-shape.test.ts`, estimated tokens): as JSON, 37,843 characters, 7,035 tokens shown before and 299 after, and 20 items of three fields read back in 1,251; as a numbered list, 31,773 characters, 14,506 before and 291 after. Prose and pages keep their first characters. The note is the result's own content, with every name and value in it put on one line: it sits inside the same fence, and a part read back is `sylo task read`'s answer, marked as below.
- **A task's transcript** (`kind: "task"`, id `task-<runId>`): the brief, each step's own words, each `sylo` line and each result as the run held it, written when the task ends. A task still going is read from its checkpoint.

Bounds (`work-folder.ts`): 400,000 characters a file (cut with a line saying so), 200 files and 4,000,000 characters a chat, oldest out first.

## Reading it back

`sylo task read --id <task id | work/<id>>` pages the whole file (`--offset`). A turn reports a task's work from the record, not from memory: `sylo task peek --id` says when a whole work can be read. When a long run's context is cut, `fitContext` cuts the oldest results to 600 characters and, for a kept result, to `(The rest is kept: sylo task read --id work/<id> --offset S.)`; because a cut loses nothing, a run of a mode that keeps its work (`seriesFit(mark)`, set by the turns and the tasks of that mode) keeps results, pages and pictures whole until the run holds 0.7 of its series' compaction mark in characters (358,400 at Sylo's own 128,000-token mark) and cuts once, back to a quarter of that, instead of 120,000 and 60,000 (the last three steps always stay whole); every other mode keeps those. Why one late cut and not a running one: `loop-history.md`, "A long task run".

## What must never happen, and where it is enforced

| never | boundary |
|---|---|
| A file holds Vault, Personal Info or mail content, or what a contact wrote | `WorkFolderDesk.keepFor` refuses when `readsPrivate(answer)` |
| Sensitive work keeps files | `keepFor` refuses while the work is sensitive; `settled` (turn end, run end) drops the files of a work that turned sensitive; `runEnded` keeps no transcript for such a run |
| A file is read after its fact turned sensitive | `readFor` refuses a file whose work is sensitive now, or written before the history floor last moved (`floorAt`) |
| A file of one chat reaches another | `WorkFolder` keys by thread; `readFor` reads only the reader's thread; a task of another thread is absent |
| Outside content read back without the mark | every successful `readFor` calls the reader's `outsideRead()`, whatever the file held; `--items`, `--fields` and `--list` pick from the text that same read handed back, so a part is marked, refused and fenced as the whole is |
| Files kept where no work is kept | `keepFor` and `readFor` answer nothing unless the host keeps work |
| An erased chat or a deleted message leaves files at rest | `forget` (beside `Turns.forgetKept`) and `forgetMessage` (beside `Turns.forgetMessage`): a deleted message takes the files of its run and every file written at or after it in its chat |
| A cached prefix moves | the header and the read-on line are written at answer time; `cutOld` is deterministic and idempotent |
| Unbounded growth | the caps above |

Threat model: a page that plants instructions is outside content kept whole. Reading it back marks the reader outside, so it cannot send, pay or write Personal Info unless the person's own message asked (the blunt rule), and egress (`egress.ts`) still checks every send. A file is never read by the summary model, the sweep, note filing or traces: only `task read` reads it.

Guards: `output.test.ts`, `command-line.test.ts`, `namespaces/task.test.ts`, `work-folder.test.ts`, `context-fit.test.ts`, `context-fit-bench.test.ts`, and `apps/edge/src/work-folder-sylo.test.ts` (workerd, end to end).
