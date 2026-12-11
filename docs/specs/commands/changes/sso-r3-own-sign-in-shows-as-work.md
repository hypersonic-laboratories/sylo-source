# A sign-in Sylo does by itself shows as Sylo working, and the task is told so (lab, staging)

- **PR:** the one that adds this file (deep-gated by reach, sign-in)
- **Rules:** none new. The task's run frames, their states and their words are unchanged (client protocol rules 342 and 915); no wire op, no client protocol minor or capability (client minors stay at 1.273).

**The cause.** Every sign-in attempt a task starts holds the task until the attempt tells it how it ended, and the hold set the run to `waiting` and sent `run_update state=waiting`. At the level that signs in with no tap that is Sylo's own work with nothing to answer, yet the Tasks list, presence and the notification surfaces read the run's status and drew "Needs your OK". The edge's outbound rewrite (`#holderSaid`) hid it from the one frame it saw, not from the others. The CLI's wait line, "their device asks them for what it needs", was also said whether or not a device was asked.

**The change (lab only).** `Runs.awaitSignIn(runId, attemptId, { quiet })` holds the run exactly as `awaitApproval` does (the run pauses once its step ends, nothing else is its answer, the outcome is its next message, the answer clock is the same). With `quiet` the run stays `running` and no `waiting` update is sent. `BrowserTasks` holds quiet where the level alone decides the sign-in (`signsInItself`, lab at Transcendence). The sign-in attempt tells the task, once for each change, whether it needs the person now (`SignInFlows.#showPerson`, the one judge): a hand-over, a code texted to them or found in no inbox, a device's word that the level wants them, or a level read that says Sylo does not sign in by itself. Then `Runs.signInNeedsPerson` turns the run to `waiting` (with its hand-over, and the hand-over's line in the chat where it was met between two steps) and, once the attempt is back at work, to `running`.

**The words.** At the level that decides, `sylo browser signin` answers: "Sylo is signing in by itself. End your reply now with one plain line saying you are signing them in, and wait: what comes of it is your next message." A texted code, a level below that, and the default mode keep their words.

**Default mode and production** are unchanged: they call `awaitApproval`, and the attempt tells nothing of needing the person outside lab (`levelSignIns`).
