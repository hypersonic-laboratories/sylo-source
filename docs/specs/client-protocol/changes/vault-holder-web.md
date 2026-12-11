# An unlocked key page counts as a device that can answer a Vault step, and is told whether Transcendence acts first

- **PR:** #2242
- **Rules:** 915 amended in place (its `holder` sentence, from change `vault_holder`), and 1078 (the `autonomy` frame a vault connection is sent); no new rule number, no wire change, no capability

The `holder` a browser task's `run_update` carries (rule 915) is `true` also while a web device's key page holds an unlocked vault connection (rule 1078) of a minor that shows a sign-in: that page answers the request by itself at Transcendence, so a browser's web app does not say "Open Sylo on your phone or Mac to sign in." while this computer is about to. The edge sends a fresh update whenever a vault connection unlocks, locks, reaches the end of its statement or its entry, or closes while a task waits on the Vault, as it does when a full device's connection comes or goes. A vault connection that is locked, or past its `until`, is no holder.

A vault connection is also sent the `autonomy` frame with `actsFirst` (rule 224) right after the plain one, at unlock and each time the level changes, as a client that carries the mark is: a key page answers by itself only at Transcendence chosen with that wording (rule 593), which the plain frame does not say.
