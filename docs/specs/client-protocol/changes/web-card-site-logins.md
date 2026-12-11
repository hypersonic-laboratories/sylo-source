# The key page's card offers the site's logins

- **PR:** (this PR)
- **Rules:** 593 (the web key page's own card) and 1093 (the pod's pick) amended in place; no new capability, no new minor, no wire change
- **Deep-gated:** yes

The web key page's card offered only a login whose `origins` held the request's origin exactly, while the same page's no-tap path and the app's own
card take in what the core's `loginMatch` does (crypto objects rule 181: `exact`, or `site`, another page of the same site on the same port). So a
login saved for `https://example.com` was never offered at `https://login.example.com` or `https://www.example.com` on the key page, though the
phone offered it and the seal (`seal_login_fill`, rule 183) takes it. The card now offers what `loginMatch` takes in: the exact ones first, then the
same-site ones, each part the newest first, at most five, and a same-site login is named with the host it was saved for. A `sibling` (another port
of the site) and another site's login are still never offered. The seal, its origin checks and the passkey check before a first tap are unchanged.

The key page also names the capability `signin_username` in its hello, so a step that asks for the email or username alone reaches it as `field`
`username` (as it reaches the app), and a login with a username and no password (an email-code or a social login) can answer it; it keeps an
identifier step's pin and the password step's under one key, as the app does, so the password step after it answers with the same account or none.

In the lab's pod (rule 1093), a refusal by the core of the copy picked first no longer ends the answer: the pod tries the next copy filed under the
domain, at most five, each refusal logged by the core's code alone, so a newer copy kept for another port of the site no longer hides the one that
fits. A run that already filled at the origin still never moves on to another account. No plaintext origin is kept beside a copy for this: the core
decides, as before.
