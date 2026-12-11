# A read of a coding session with no line named gives its newest lines

- **Rules:** 173 and the `sylo remote read` row of the actions table, amended in place (no new rule, flag, op or code; the device-host spec is unchanged: it already reads a session from its end, rule 63).

**What changes.** `sylo remote read --session <id>` with no `--after` gives the session's newest page: a session's is read from its end (`code_session_read` with `last`), a run's is read on from a page before the line its computer last reported, up to its end. `--after 0` still reads from the start. `sylo task read --id cN` on a coding session lane reads the same way. A turn that reads a session to say how it went now reads what it did last, not its first lines.

**The tainted line.** A session that read outside content by itself has its requests for approval denied, but what its own settings let it do without asking still runs. The line `list`, `status`, `read`, `start` and `send` show for it says so, and that its lines say what it did, in place of saying it can only read and think.
