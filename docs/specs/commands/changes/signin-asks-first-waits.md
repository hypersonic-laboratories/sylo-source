# A sign-in the device asks the person for first waits for their answer

- **Rules:** amends rule 275 of `sylo browser signin` in place, `signin-level-lab` where it ends a `level` hold as `held`, `signin-card-waits-lab` where it says only the request's day bounds a wait, and the client protocol's rule 1093 (the pod); no new stop reason, wire op, client protocol minor or capability; deep-gated (credentials)

A device says `signin_hold` `needs_you` with `level` for a login the person set "Ask me first", and for a login or seed kept for another page of the site, which is asked once (client protocol, rule 593, change `site-asks-once-again`). It then shows them the card. The attempt used to end `held` on that word, which closed the card and dropped the push before they could answer.

**The wait.** On `level` the attempt now waits on the person as it does for a code texted to their phone: the run shows it needs them, the request stays open, and the phones are asked when no device of theirs is in front (client protocol, rule 591). The login they are asked for is not filled before their yes. It is the same when no device was connected and one that connects later says `level`.

**Nothing else answers in their place.** While the person is asked, your Sylo's own copy of an "On its own" login for the same site is not filled: the pod counts `level` as a device's answer and stands down (client protocol, rule 1093). Another device's word that it cannot answer (no login, no seed) does not end the wait. A never-fill list does, as before. A device that has a login set "On its own" and answers by itself is still taken: the first device's seal wins (client protocol, rule 742).

**How it ends.** On their yes the attempt goes on with the page; when the page moved under that yes, it is back at work on its own clock until a request asks them again. On "Not now" it stops `declined`. With no answer it stops `timed_out` when the request does, in words that say why:

- In your Sylo's own browser, the browser parks after about 35 minutes of waiting on the person (longer while they watch it or another task works in it), and the request goes with it: "Sylo's browser closed while the sign-in to {site} waited for your answer, so it stopped. Ask again to start it over." No second request is opened in the browser that is closing.
- In the person's own Chrome, which is the only browser of a Sylo on their computer, nothing parks. The request lasts its day (`SIGNIN_MAX_MS`), unless that Chrome goes away first (the task is then told that instead): "The sign-in to {site} waited a day for your answer and none came, so it stopped. Ask again to start it over."

A yes after either end fills nothing and starts nothing: the device is told the request ended, and its card closes. These ends are the same for a texted code and for a sign-in no device could answer.

**Codes.** A seed they are asked for is still waited for when the look in their mail finds no code; a code the mail does give goes in as before.

**A restart** resumes a wait on the person with no clock, whichever word began it, and remembers that a device asked them, so the look in the mail that the restart cut short does not end it.

`held` stays the stop for a word that no answer of theirs settles: a code no device holds a seed for and no mail can give, or a word this build has never heard.
