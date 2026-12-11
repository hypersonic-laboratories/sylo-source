# Calls coming soon: no `call` for an account the edge doesn't yet offer calls to, and naming it says calls are coming soon

- **PR:** this one
- **Rules:** a new section, "Calls coming soon", beside "Store builds"; rules 78 and 115 amended in place (`--tell calls` is offered where calls are coming soon and says so; `call` is left out of the catalogue and the index there, with the section's words in place of rule 115's; a host that offers no calls still answers `unavailable` with rule 115's words); no new code, flag, action or frame member, no client protocol minor, no capability; not deep-gated
- **Nothing changes** for a store build, for an account the edge offers calls to, or where the edge has no calls at all (production): their catalogue, index, help pages and prompt read byte for byte as before.

Phone calls are tested before they are offered to everyone. The edge's `CALLS` var takes a third value, `testers`: calls are on, but the line is built only for the accounts the Worker secret `CALL_TEST_ACCOUNTS` lists (account ids, at most 16, honoured only where `SYLO_ENV` is `local` or `staging`). For every other account on that edge, calls are coming soon:

- **The line.** Its command line has no `call` namespace (`CatalogOptions.callsSoon`): it is not in the catalogue, the index or `sylo help`.
- **Naming it.** A line naming `call` (`sylo call start ...`, `sylo help call`) is refused, before any handler, with `unavailable`, the message `Phone calls are coming soon to Sylo, so nothing was dialled.` and the hint `Tell them calls are coming soon, then offer what you can do now: find the number for them to call, or write the message or email instead.` (`CALLS_SOON`), in place of `unknown_namespace`. A line held or narrowed from it says the same.
- **The guide.** `Offered.soon` names the namespaces left out this way. `sylo about show --tell what-i-can-do` and `--tell limits` add `Phone calls are coming soon.`; `--tell calls` is offered and answers `Phone calls are coming soon. For now I can find the number for you to call, or write the message or email instead.` No part of the guide says I call businesses.
- **The desk.** The account's calls desk has no line, so it offers nothing (rule 115): no call settings or voice are synced, every call frame is refused `unavailable`, a Transcendence envelope is not in force, and nothing can be prepared or dialled whatever reaches it.

A store build keeps its own words: no `call`, refused as a namespace nobody named, and never said to be coming. `CALLS` set to `on` is calls for everyone, as before.
