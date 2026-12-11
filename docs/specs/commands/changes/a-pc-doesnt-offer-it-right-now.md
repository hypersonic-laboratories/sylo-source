# What `sylo mac` says when a PC doesn't offer an action: that it doesn't right now, not that only a Mac can

- **PR:** the pull request that adds this file
- **Rules:** amends change `a-pc-is-called-a-pc` (the words of a Mac's own commands on a PC: rule 197's `unsupported` said for a computer that isn't a Mac); no new rule number, action, flag, code, op or frame member, no client protocol minor, no capability; not deep-gated
- **On a Mac:** a Mac's `unsupported` reads `Their Mac doesn't offer that right now.` as before, and so does every definition, help page and the prompt. The one result that changes, from any computer, is `runs_code`'s hint, which the command now says as rule 213's row writes it (below).

**Why.** Change `a-pc-is-called-a-pc` had a call of an op a PC doesn't list read `Their PC can't do this: only a Mac can.` That was true when a PC listed only its window ops. It is untrue now: a PC lists the files actions (among them changes `files-write-on-a-pc` and `files-bytes-on-a-pc`) and the four Obsidian actions (change `obsidian-on-a-pc`), and a PC whose app is older than those lists fewer than a newer one. So the words state what is true of that PC now, as a Mac's do.

**The change.** A call to a computer that isn't a Mac, refused `unsupported` with no detail, reads `unavailable` with the message `Their PC doesn't offer that right now.` (their computer, for one that isn't a PC) and the hint `sylo mac status says what it does offer.`, which lists the actions that computer offers. The details `no_hands` and `host_elevated` read as change `a-pc-is-called-a-pc` says.

**Rule 213's `runs_code` row.** Its hint is unchanged, `... Tell the person if they want that, so they add it themselves in Obsidian.`; the command said its last sentence as `If the person wants that, tell them to add it themselves in Obsidian.`, and now says it as the row writes it.

**Not changed.** The command code, the ops a PC lists and `sylo mac status`'s list.
