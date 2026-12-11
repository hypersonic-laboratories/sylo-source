# A background task says what it cost

- **PR:** #2361
- **Rules:** 45 and 63 amended in place (the `Task:` rows); no new rule number, op or code; no client protocol minor, the wire takes the capability `remote_task_facts`; deep-gated

A session's and a run's background tasks (rules 45 and 63) may each be followed by one row, `Facts: <id> <model or -> <started ms or -> <ended ms or -> <tokens> <tool uses>`.
`<model>` is a model as the program names it, 1 to 64 plain characters (`A` to `Z`, `a` to `z`, `0` to `9`, `.`, `_`, `:`, `/`, `[`, `]`, `-`), from the last answer of the sub-agent's own transcript (the program's `<synthetic>` is none), and `-` where there is none.
The times are milliseconds since 1970, read from the `timestamp` of the program's own records: the start is the record of the launch, the end is the program's notice of the end (for a task that ended with no notice, the last line of its own transcript), and `-` where the records say none.
`<tokens>` and `<tool uses>` are summed from a sub-agent's own transcript, as the program's panel counts a worker: input, cache creation and output tokens of every answer, never the cache reads, and every tool call; both 0 for a command.
The sums are kept for each task and added to as its transcript grows, at most 16 MiB of it in one answer, so no answer reads a transcript again from its start; a line longer than 8 MiB is none of the records.
The row is only written when the records give any of it, and an edge that does not know it drops it as a row of no task.

A sub-agent's own lines (rule 63, a `task` read) now begin with what was said to it: a user line of its transcript that is no tool result, notice or reminder is a line `you said: <text>`, the text cut and masked as any line is.
Its first line is its brief.
