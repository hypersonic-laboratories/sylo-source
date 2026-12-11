# In lab, a read of a coding session gives its lines without numbers

- **PR:** #2860
- **Rules:** 173 amended in place (one sentence); no new rule number, action, flag, code, op or frame, no wire change, no capability, no client protocol minor; not deep-gated

A read of a coding session wrote each line as `[29] says: ...`, and the model repeated the number to the person ("see line 29") though the person has no line 29 to look at. In lab (where `RemoteSessions.proactive` is true, a loop mode) `sylo remote read` now writes each line as two spaces and its text, with no number. The state line, `next: <cursor>` and `more: read on with --after <cursor>` are as before, so `--after` pages on as it did; a line of the session that holds a line break stays inside the indent, so it cannot pass for the cursor. `read --at` opens its page with `Around <n>:` where it said `Around line <n>:`. The default mode, and production, write the page as it was, byte for byte, and so does the action's manual, which is the same in every mode.

The claim ledger reads a session read by its state line and the session's own lines (`sessionReadDigest`): it now takes the indented lines after the state line as well as the numbered ones, so a claim about what a session did is still backed by what the read showed.
