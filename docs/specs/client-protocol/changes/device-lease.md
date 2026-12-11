# A lease on this device before Sylo signs in by itself

- **PR:** #2233
- **Rules:** 593 amended in place (the device lease; no new rule number, no wire change, no new capability, no client protocol minor)
- **Deep-gated:** yes

Transcendence no longer lets a device sign in by itself on the level alone. Turning it on asks how long this device may do so, 24 hours, 7 days or 30 days (30 days the most), and one Touch ID, Face ID or fingerprint on this device grants it. Inside the lease no sign-in asks for a touch. Shortly before it ends, and when it has, the main chat says so with the same choice of lengths and one touch to renew it, and the desktop app shows a notice. After the end, by-itself answers stop and the step shows its usual ask.
The lease is the device's own check, never the server's: a statement `{v, for, account, version, until}` signed with the device's `biometric` presence key (the request-proof format, over a digest of `POST /lease/transcendence`), kept in the device's store and verified against its own chain at every answer and every seal. It is for the autonomy `version` it was made at, so a level set again anywhere ends it. The 30-day cap is enforced in that check, not in the picker. A device with no biometric key cannot make one and says so plainly; a store build never answers by itself. No key is held in the cloud, nothing is sent, and a sign-out forgets the lease.
The `byItselfChoice` boundary (`packages/protocol/src/client/signin-by-itself.ts`) answers `wait` for a lease that does not cover, so every caller is held to it. The desktop notice (`mayAnswerByItself`) now counts a lease that stands, so a card on a device with none is told at once.
The web key page (`apps/keys`) feeds the same input from its own unlock: the lease is the unlock, for the level as it reads, at most 12 hours (its lock's cap), and the page drops it when it locks.
