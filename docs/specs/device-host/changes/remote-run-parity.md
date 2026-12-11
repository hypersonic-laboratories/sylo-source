# A Remote run survives an app update

- **PR:** #4007
- **Rules:** 56 (item 4) amended in place; no new rule number, op or code, and no client protocol minor or capability

Only what is not about the run's configuration is kept from this change; the configuration is the person's own (change `host-run-terminal-config`, rule 43), so the host no longer builds an MCP configuration, extras file or system prompt for a run.

- **Carry on, never re-admit.** The peer check (rule 58) is unchanged. A helper of a replaced bundle fails it for ever, so for a Claude Code run an earlier host started with a helper (its `helper.json` is in the run's folder) the host ends the run before writing to it (`helper_stale`, not a failure) and carries its session on (rule 57) with the same words.
- **Reaping.** Any run idle for two hours is ended (`idle`) and resumes with the next words. Only the process group in the run's own record is signalled.

Vectors: none (no op, argument or code changes).
