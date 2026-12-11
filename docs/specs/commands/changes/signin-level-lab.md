# In lab, at Transcendence, the level alone decides a sign-in: no wait, card or hand-over; a social site and wider counts

- **PR:** #2818
- **Rules:** amends `sylo browser signin` (change `browser-signin`) in place: one new stop reason, `held`, and the one place an attempt waits on the person; no new wire op, no client protocol minor or capability (client minors stay at 1.273); lab only (`LoopMode.levelSignIns`), the default mode and production unchanged; deep-gated

The code owner's decision: the autonomy level alone decides a sign-in. At Transcendence (acts first and tells you after) no sign-in waits on a card, a tap or a hand-over; only payments and Vault changes ask. Below it the ask is as it was. Built for staging first (11-10): the switch is a lab loop mode member, so production, which refuses every mode, and the default mode never run it.

**The gate.** `LoopMode.levelSignIns` (`packages/loop/src/modes.ts`), set by lab (and so by `dispatch` and `router`, which are lab otherwise) and by no other mode. The edge reads it as it reads `keepsWork` (`Sylo.#levelSignIns`, once per object) and combines it with the level in the one question every change below asks: `Sylo.#signsInItself` = the mode says so, and the person is at Transcendence with the new words, and the clients are not a store build's. A failed level read says no.

**The boundary.** `SignInFlows.#waitOnPerson` (`apps/edge/src/box/signin-flow.ts`) is the one place an attempt waits on the person, from six call sites. It takes the live word and the stop its caller would end in. Where `signsInItself` holds it neither hands the task over nor waits: the attempt ends in that stop, with no card, no `waiting` step and no hand-over. Anywhere else it hands over and waits, as before. The stops by caller: a device's `needs_you` word that no rule maps (`no_seed` on a field that is not a code, `level`, any word a later build adds) is `held`, the word kept in the log only; a code the device holds no seed for and the person's mail does not give is `no_code`, or `code_elsewhere` when the page sent it to an address the mail cannot read; a check that stands in the person's Chrome too is `check`; a connected device that never answers is `no_device`. A code the device holds no seed for, on a step that offers no emailed code, is `held` at once (nothing in the mail can answer it). A stop made through the boundary is for the word that stands: the device's word is read again after the level, and a word that was replaced meanwhile is not stopped on.

**The code texted to the phone is never stopped.** A code the site texted (`attempt.texted`, from `--texted` or the page's words) is the person's one sign-in ask at every level, and a correct outcome at Transcendence. The boundary takes it as `"texted"`: it waits, with no clock, and is not ended by the gate, by a device's `no_seed` (its request has no mail look either) or by the rule above. In lab, whatever the level, a wait for a code that every inbox was read for and none held says so (`codeAsk` `missing`); the default mode says nothing of why.

**A look that is never begun.** Where the level alone decides, a `no_seed` code whose look in the mail is over or will not be (the site cannot be told, a rival, another look running, the level, the counts) ends in `held` at once (`RequestResult` `unlooked`, or the same read at the attempt's own `no_seed` check, whichever comes second), in place of the person's card and the 6 minutes of the clock.

**The new stop.** `held`: "Sylo couldn't sign in to {site} by itself this time, so it stopped. Ask again, or sign in there yourself." The words for `no_code`, `code_elsewhere` and `check` are unchanged; none names a card, a tap or a device.

**A social network's site.** At the level alone, the look in the person's mail for a code or link is made at a social network's site like any other (`fillsAt(..., "unattended")` is not asked); the frame and the page being one site is. The device's own answer to `signin_clear` is unchanged here.

**The counts.** `ApprovalDesk.spendSignin(runId, wide)`: with `wide` a task may start 20 sign-ins by itself and a UTC hour 60 (main: 3 and 8); the day's count (100, shared with every action that goes without a card) is the same. A count used up where the level alone decides ends the attempt in `caps` (`RequestResult` `capped`), in place of leaving the code to the person. The device's own counts are a later change.

**Not in this change.** The wording mark (a Transcendence chosen from an older client), identity and consent pages, the filled-login press, the identity providers on the never-fill list and the device's counts.


**Already so.** A device answering an earlier request of the same attempt already starts the look in the mail for a later one (`SignIns.approve`), a social network's site included; the spec accepts this and it is unchanged here.
