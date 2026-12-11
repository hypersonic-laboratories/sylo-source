# A sign-in that needs a code only the person has asks for it once, at every level

- **PR:** #2819
- **Rules:** the `run_update` member list amended in place (`codeAsk`); capability `signin_code_ask` (`CAPS`), no new minor and no new rule number; deep-gated

A code a site texted to the person's phone is the one thing Sylo cannot read for them: no inbox holds it, and the Vault has no seed for it. In the lab mode, when the task says so or the code step's page does
(`sylo browser signin --texted`, commands change `browser-signin-texted`), the sign-in attempt opens the code's request with no look in the mail and waits on the
person with no clock of the attempt's own (the task's wait keeps the browser watch's clock: commands change `hand-over-says-what-to-do`). With the capability `signin_code_ask`:

- `run_update` may carry `codeAsk`, one of `texted` (the site texted the code to their phone) or `missing` (every connected inbox was read, spam included, and
  none held it). It is the edge's own word for why the attempt waits on the person to type a code, sent on every update while that wait lasts and absent once it
  ends. It carries no code, address, number, key or id. It is dropped for a connection that did not say the capability, which shows the wait as it always did.
- A client draws it as a card at every level, Transcendence acting first included (on the code owner's decision, a phone code is the one sign-in ask): "<site> texted a code to your
  phone. If the text came from that site, type the code here and Sylo fills it in." (or, for `missing`, "No code from <site> came to your inboxes, spam included. If you have it, type it here and Sylo
  fills it in."), with no action of its own. A payment that waits is still drawn first.
- The person types the code in the chat of the device they are using. Your Sylo takes words that are only a code for an open code request before any run reads
  them (`SignIns.judgeCode`, the phone's `answerWithCode`), seals them to that request's fill key and fills them, as it always has: the code never reaches the
  model, a record, a log or a frame.

`missing` is said only where the lab mode's own sign-in switch decides it; this change sends `texted` alone.
