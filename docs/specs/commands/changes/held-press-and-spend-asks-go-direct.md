# In lab, the question a held press waits on, and any question about paying, reach the person themselves, and one blocked step is one message

- **PR:** #2799
- **Rules:** 85, 107 and 221 (amended in place for a loop mode that sets `asksDirect`, which is lab; the default mode reads them exactly as before; no new rule number, no wire change, no client protocol minor or capability; deep-gated)

**Rule 221, where a browser task's question goes.** A task's `sylo task ask` goes to its conversation (rule 221) in a mode that asks through the conversation, except in a mode with `asksDirect`, where two questions go to the person themselves, in the task's thread, with its options as the question's answers, and take nothing over (no take-over card, no "Asked you to take control" line, no "needs you" line, no push beyond the question's own): one blocked step is one message, the question. The conversation never answers either on their behalf.

1. **While a press is held for the person's go-ahead** (rule 85, a mode with `pressAsks`): from the refusal until a press goes or the task takes any message (the person's, the conversation's, an outcome). Their answer, with the question it answers, is their request from then on (rule 85, "Their answer, with the question it answers"), so the press their yes answers goes when tried again. A relay of the conversation's still counts toward the request only as before: from a turn that read nothing from outside.
2. **A question the reader of rule 107 reads as about paying or being charged**, asked again after the task was told, once, to pay through `sylo browser pay` (rule 107's refusal is unchanged). Where `asksDirect` is set that reader reads every question of the task, not the first of each stretch alone; a question it reads as not about paying, or could not read, goes as every question does.

The conversation's hand-off of a question, `--takeover` and a check for people are as before. A mode without `asksDirect` (an account with no loop mode, which is every account in production) sends every question as rule 221 and rule 107 always said, and reads the first question about paying of a stretch only.
