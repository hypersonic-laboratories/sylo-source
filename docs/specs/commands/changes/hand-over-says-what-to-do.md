# A sign-in that needs the person says what they really have to do, and every hand-over hint names `--takeover`

- **PR:** #pending
- **Rules:** 105, 106 and 107 (the hand-over hints, amended in place), the rule for `sylo browser signin` (changes `browser-signin` and `browser-signin-texted`, amended in place), the watch's re-ask (rule 87's ten minutes, amended in place); no new wire op, no capability; deep-gated

**Hand-over hints.** Every hint that tells the task to have the person take over the browser names the flag that does it: `Ask them with sylo task ask --takeover to take
over the browser and ..., then end your reply.` That is the field only their device fills (`secret_field`), the link no request could open for (`sylo browser fill` with no
ref), the sign-in no attempt could start for (`sylo browser signin`), the checkout total not read for sure, the checkout their card store does not pay at, payments they
stopped, the checkout this browser cannot pay at, and the payment the page asks them to finish. A question without `--takeover` puts no take-over card in their chat and
has no clock or re-ask, so a hint that left it out sent the person no way to act.

**No turn back to fill.** Where `sylo browser signin` or `sylo browser fill` with no ref has just handed the step over because no device request could open, the task's next
`sylo task ask --takeover` in that stretch of its work goes through, and is not refused once with "Run sylo browser fill" (`FILL_IS_THEIR_DEVICES`): the box itself has just
said that fill could open nothing. The device-update line for a link (`LINK_UPDATE_NEEDED`) is unchanged. This skips that one redirect and nothing else: the box never types a
password in plain text, a secret reaches a page only sealed to the person's device, and a code they type still goes only through `judgeCode`, sealed to the request's fill key.

**The answer as the attempt starts.** `sylo browser signin` answers before anyone knows what the sign-in will need, so its words guess at no wait: the default mode's
line is `Sylo has started signing in, and they will be told here if they need to do anything. End your reply now and wait: what comes of it is your next message.`; lab's
is the same start, then `End your reply now with one plain line saying the sign-in has started and, if the job is under way, the item and price so far, and wait: what comes
of it is your next message.`. In lab, `--texted` (where the site did text a code) has its own line: `Sylo has started signing in, and the site texted a code to their phone.
End your reply now with one plain line saying that once the code arrives they type it here and, if the job is under way, the item and price so far, and wait: what comes of
it is your next message.`. The line for the level that signs in by itself is unchanged.

**The watch's second ask.** When a page handed to the person has not moved in ten minutes, the line put once more names what they have to do: for a code the site texted
them, or one no inbox held, `Still waiting for the code <site> sent you: type it here, or tell me to stop. If it doesn't come, I'll stop this.`; for a request their phone
or computer answers, `Still waiting on you at <site>: approve it on your phone or computer, or tell me to stop. If it stays as it is, I'll stop this.`; for anything else as
before. The clock is the same for all of them, a texted code included: asked again at ten minutes and stopped at twenty (I1), so a task parked on a code never holds the
browser past its clock. The attempt's own clock (the time it works by itself) still does not run while it waits on the person.
