# Only a person's own Stop or Not now closes a task with "as you asked"

- **PR:** #2848
- **Rules:** 82 (amended in place; no new rule, code or operation, no wire change, no client protocol minor or capability; deep-gated)

**Rule 82.** The closing line `Stopped "<title>", as you asked.` is said only for a stop a person made from a device: Stop, or Not now on a hand-over. The loop used to default a stop that named no cause to the person's, so any caller that forgot to say why could make the line a lie. The default is gone: every stop names its cause, `"person"` is written only where a device's stop frame is mapped, an import's or a routine's run (which say no closing line) is stopped as `erased`, and a stop that somehow names no cause ends the task `stopped` and says no line. No stop that was said before says anything different.
