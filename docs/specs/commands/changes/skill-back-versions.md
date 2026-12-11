# `sylo skill back` returns a made skill to any of five kept versions

- **PR:** #4564
- **Rules:** 247 amended in place (`made` lists the kept versions with their days; `back` takes `--version`); no new rule number, action or wire change; lab only, where a deployment sets `LEARNED_SKILLS`; deep-gated (a write to the bundle registry)

**Rule 247, amended.** The record keeps up to five versions of a made skill from before its rewrites (the review's, one the person accepted, or a going back), newest first, and up to 48 across all of the person's made skills: past that, the oldest of every skill's goes first, never the one just kept. A record written when one version was kept is read as a list of one.

| Action | Gate | What it does |
|---|---|---|
| `sylo skill made` | read | As before, and each made skill names the versions kept to go back to, newest first, with the day each was replaced (`earlier versions kept, newest first: 1 from 2026-11-20, 2 from 2026-11-19`), in place of whether a version before is kept. |
| `sylo skill back --name <id> [--version <n>]` | write | Returns a made skill to the kept version `n` (1 to 5; 1, the default, is the one its last rewrite replaced), as the next version, and keeps the version it replaces as the newest kept, so `back` again (version 1) returns to where it was. The skill is theirs from then on; a version that held words from outside comes back marked so. |

`back` answers `not_found` ("No version of that number is kept for a skill of that id") when no version of that number is kept, and its other refusals are as before. A turn's own rewrite of the skill, the skill's removal, archiving, forgetting everything and Remember going off drop every version kept for it, as they dropped the one.
