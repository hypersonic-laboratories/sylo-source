# A session that goes quiet in a turn is not read as a stall

- **PR:** #3047
- **Rules:** 173 (amended in place; no new rule number, op, code or frame, no capability, no client protocol minor; not deep-gated: it adds words to a result and to a manual, and changes no gate)

A turn that read `sylo remote status` or `read` of a coding session in the middle of a long step (an edit, then a pause while the program thought or ran a tool) saw `working` and no time, took the quiet for a stall, and briefed a task that ended the session's turn with `interrupt` (seen in a staging check of Remote). The host's own rules that ended a session on their own are gone since ([host-never-ends-a-session-on-its-own](../../device-host/changes/host-never-ends-a-session-on-its-own.md))); this was no host rule but the model's reading of a result with no time in it.

Where a loop mode is in effect (staging's lab), `read` of a session in a turn now says when it was last active in its state line, and under that line, and at the end of `status` when any session it tells of is in a turn, one sentence says that a session in a turn can go quiet for a long while, thinking or running a tool, which is not a stall, and its turn is ended only when the person asks. The manual of `interrupt` says the same in both modes. The default mode's results, a session that waits and `read --at` are as they were.
