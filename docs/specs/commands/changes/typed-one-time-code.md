# In lab a task types a one-time code into a field that asks for one

- **PR:** #pending
- **Rules:** none new; `sylo browser type`, a type step of `sylo browser act` and `sylo browser press` amended in place for the lab mode; no client protocol minor or capability (client minors stay at 1.273), a browser-box minor (change `typed-one-time-code` of the browser-box spec); deep-gated

Lab refused a code typed into a field named for one before the browser saw it (#2932: a made-up code is no source), and the browser refused any text into a
field that is secret-class. The code owner's decision for the staging lab: a Sylo that has a code, from a mail it read or a text it was given, types it itself, in its own browser and in the person's Chrome.

In the lab mode only (`LoopMode.typedCodes`, in lab, dispatch and router):

- The words-and-digits refusal of `sylo browser type` (`code-typed.ts`) is gone: a type, or a type step of `act`, reaches the browser as any text does.
- The sign-in typing boundary (change `signin-typing-boundary`) no longer refuses a field marked `fills-code` and no other mark; a `fills-username` or `fills-password` field, an address typed at a
  sign-in and a key with no target at a sign-in are refused as before.
- `type` and `press` carry `code` (`true`) to a browser of box minor 40 or later, and never to an earlier one, so a Chrome that has not updated keeps its refusal (`secret_field`). The browser puts
  the text only into a field that is a one-time code's (browser-box rule 70.5) and refuses a password's, a card's, a PIN's or a token's field with `secret_field`.

`sylo browser signin --texted` and `--by-code` are as they were: the device still fills a code it asks the person for or reads from the inbox. The lab browser prompt says a code the task holds is typed
with `sylo browser type`, and that it never guesses one. The default mode is untouched: no `code`, the old refusal at the browser, the sign-in boundary as written.
