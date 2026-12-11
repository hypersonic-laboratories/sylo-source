# In lab, a sign-in no device can answer waits on the person with a card and a push instead of stopping `no_device`

- **PR:** (this change)
- **Rules:** amends rule 275 of `sylo browser signin` in place: no new stop reason, wire op, client protocol minor or capability; lab only (`SignInParts.levelSignIns`), the default mode unchanged except for the words of `no_device`; deep-gated (approvals, credentials)

**The wait.** In lab at Transcendence, a password or code request that no connected device can answer (none connected, or none that can open the Vault) and that your Sylo's own copy of an "On its own" login did not take no longer ends the attempt `no_device` or `no_vault_check` at once. The attempt hands the task over as it does below Transcendence (the run shows it needs the person, the request stays an open card), and goes on when a device answers. Nothing else bounds the wait but the request's own day (`SIGNIN_MAX_MS`), which still ends it `timed_out`. The thread is never blocked: the task waits as any task waits on a sign-in.

**The push.** `signinPush` takes one more input, `unanswered` (`SignInFlows.deviceAskOf`), which counts like a texted code or a device's `level` hold: the request is pushed at Transcendence too, unless a device of the person's is in front. The record's `step=push` word for it is `no_device`.

**The words.** `stopWords("no_device")` is now "None of your devices answered for your Vault in time." in every mode; no stop tells the person to reconnect a device.

`no_vault_check` says "None of your devices that are on answered for your Vault." (no advice to add a fingerprint, face or passkey check). In lab it is no longer reached at once either: a connected device that cannot answer waits like none connected, and a device that connects later is shown the open request by the sync.

**A phone that cannot confirm.** The `unconfirmable` end says "None of the person's devices could check that it's them, so nothing changed." with the hint "Say so in one line, and don't ask them to change anything on their device." (commands rule 163's list, in place). In lab a kept Vault request is not ended by a device that answers it cannot confirm: it stays open, pushed, for another device that can, and ends only by its day or an answer.
