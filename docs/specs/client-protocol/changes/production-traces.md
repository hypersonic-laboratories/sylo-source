# Production may keep diagnostic traces for its internal accounts who agreed

- **PR:** (this PR)
- **Rules:** 650 amended in place; no new rule number, no wire change, no capability, no minor; crypto objects rule 144 reworded (its change
  `trace-key-held-by-team`)

Rule 650 said production lists no one. It now says production lists only its internal accounts (the team, and family who agreed), at most 16,
with a trace key of production's own, never another deployment's, whose private half is never on the server. An account is still listed only
when its owner has agreed, and what they agree to is now said: that the team may read their traces. The team holds the trace key, one
key for every account the deployment lists; the person does not (rule 650 said "the owner holds the trace key", which read as the person).
Everything else in rules 649 to 653 stands: no frame, no client setting, 14 days and the newest 400, deletion when words go, never in a log or
analytics. A list without a key, or a key without a list, still keeps nothing.

Production is held to it in three places. The repository: the account list and the read token's hash are Worker secrets there and a test
refuses them in production's section of the edge's config, and the trace key's public half, written there as a var, is refused when any
other section writes the same one (`tools/src/production-never.ts`, `productionSectionRefusals`). The deploy: it stops when
`DEBUG_TEAM_RECIPIENT` is a Worker secret on production, where the repository can't see whose key it is. The edge: on production staging's
public half is no key, so nothing is kept, and the health check answers `trace_key_of_staging` (`stagingTraceKeyInProduction`), whichever
way it was set.

Nothing about the frames changes.
