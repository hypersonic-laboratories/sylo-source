# Ghost chat: Personalized or Unpersonalized

- **Rules:** 1127 and 1131 amended in place; no new rule number, no new capability, no new field
- **Deep-gated:** no (the app's default and its words change; the edge already read nothing of the person's when `memory` is off)

The `memory` field of `ghost_send` is now described to the person as Personalized (true) or Unpersonalized (false or absent), a choice on a settings sheet of the temporary
chat as ChatGPT's has, and the app opens a ghost Personalized. The wire is as it was: absent still means off, so an older app is never given more than it asked for.
An Unpersonalized ghost's prompt carries no standing lines and no recall tool, which `apps/edge/src/ghost.test.ts` holds.
