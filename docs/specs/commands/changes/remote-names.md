# A session is named the way the person names it, and their own message goes in place of words after a read

- **PR:** #TBD
- **Rules:** 175 (amended in place; no new rule number, flag, error code, wire change, capability or client protocol minor; the prompt prefix is unchanged; deep-gated)

**Names.** One matcher (`packages/cli/src/remote-names.ts`) says which of the person's own coding sessions a text names: by the title the list shows, or by a word of three letters or more of its title or its folder's last segment that no other listed session of theirs has (NFKC, without case, whole words, generic words never name). The command (`--session` now takes a name as well as an id) and `remoteSessions` both use it, so they cannot come to different answers. More than one session that fits is a question to the person naming at most four of them; none is `not_found`. Only sessions the person started themselves are named; a run your Sylo started is not.

**Their own message in place of words.** In limited work a `--text` to a named target, or in a start, is replaced by the person's own message for that target before the object is built, so the card and the send hold the same text, and the result adds `Their own message went in place of your words.` The edge boundary is unchanged: it sends only a text that is exactly the person's own words as it reads them again, so the model's words are never sent from limited work (N1). A target is chosen only by the person's own message (N2).

**It.** "It" is the one session this chat last gave the person's words to (within `RUN_LIVE_MS`), from the message ledger. A limited start with no folder may use the folder one of the person's own sessions works in, only when the message mentions no known folder, on that computer, with a whole listing. A turn that cancels a task of its chat carries what the person asked that task.

**One boundary.** The messages that go place the words once: the target must be the one place they name (a session by name, or a folder of a session of theirs they state), two or more places are asked about whatever `--session` says, and only when they name none do "it" and the one live run of the chat apply. The names are matched against the titles the list shows; the listing does not say where a title came from, which is a known limit.

**Refusals** say what to do next and never why; none says outside, content, their words, own message, limited, allowed or rule.

Guards: `apps/edge/src/remote-names.test.ts`, `apps/edge/src/remote-commands.test.ts`, `apps/edge/src/remote-stopped-task-wire.test.ts`, `packages/cli/src/remote-names.test.ts`, `packages/cli/src/namespaces/remote.test.ts`.
