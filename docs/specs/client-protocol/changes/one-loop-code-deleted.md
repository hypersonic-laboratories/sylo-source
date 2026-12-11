# One loop: the code of the retired side is deleted, and what a rule now reads

- **PR:** the change that made one loop for every account
- **Rules:** 593, 739, 1034, 1087 to 1098, 1127 to 1142 and 1153 amended or retired where named below (no rule is renumbered and no new rule number is taken; no frame, member, value or capability changes with this file, so it takes no name in `caps.ts`)

The change `one-loop-default-mode-retired` named the dead text; the code that implemented it is now deleted, so the rules read as the code behaves.

- **A device answers a sign-in with no level, count or build.** Rule 593 (and rule 739 for the server's own look) no longer reads the person's level, the
  counts of sign-ins a run, an hour and a day, or whether the client is a store build's: the only things that hold a by-itself answer are the login's own
  `fills` ("Ask me first" is never answered unasked), the one-site check and the request's link, state, age and skew checks. The counts are kept and refuse
  nothing. The capability `no_gates` stays in `caps.ts` as a name; a device may keep offering it and nothing reads the answer.
- **The level** (rules 222 to 233): the person's level is read by the call card only (Conservative asks first). The app's Vault step is a quiet line at every
  level; a payment's card and a code the person types stay cards. Personal Info is saved with no passkey check (a login, a card and the level keep theirs).
- **Frames offered "only where a loop mode is in effect"** (rules 1087 to 1098, 1153 and the `pod_logins` `on` member of rule 1091): the frames are offered by the
  place; `on` is true wherever the place keeps pod copies. Ghost chats and Uncensored chats (rules 1127 to 1142) are offered by the deployment, not a mode.
- **Rule 1034** (the work ledger's digest): the loop does all of it for every account.
- **The developer screen** has no Loop mode section, and nothing in the app or the edge chooses a mode.
