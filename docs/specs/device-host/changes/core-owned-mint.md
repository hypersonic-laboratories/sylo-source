# The host core renews its own edge tokens

- **PR:** this one
- **Rules:** none new; the connection is unchanged on the wire. This is how the host gets a token, which no peer negotiates.

The page used to be the only source of the host's edge tokens: it held the session's secret and handed over each token, so a page that stopped
answering left the link down for as long as it stayed silent. The page now also hands the host the session's secret (`hands_session`, at sign-in and at
every start of the app, once the host is linked), and the host asks the backend for its own tokens, at once when the connection wants one and ahead of
the held token's end (about every ten minutes), with no page, web view or timer of the page on the path. The page's own hand-over of tokens is unchanged,
and either side may supply a token: both are for the same account.

- **Where the secret goes.** To this build's own backend only: the origin compiled into the build (`SYLO_API_URL`) and the one path `/auth/token`, a
  POST with `content-type` alone, no cookie, no redirect followed. A build with no backend, or whose system has no way out, takes no session and its
  page hands every token as before. The secret never reaches a log, a frame, the page's state or any command's answer.
- **Where the secret lives.** In memory. Once a token it made names the account this computer is linked to, it is also sealed by the system for this
  host (the login Keychain on a Mac build signed by a team; Windows' data protection in a file of its own, `session-secret`, with a purpose of its
  own), so a start with no page asks with it. A Mac build signed by no team holds it in memory only. A session whose token names another account is
  dropped and never sealed. It is forgotten (memory and keystore) on the page's sign-out (`hands_session_forget`), the backend's `unauthenticated` (a 401
  with exactly that error), an unlink, a refusal that forgets the link, and a new session replacing it.
- **Retries.** A transient failure (no answer, a timeout, a 5xx or 3xx, any other 4xx, an unreadable body) is asked again after 5 s, doubling to 5
  minutes, for ever; a 429 waits its `retry-after`, held between 30 s and 15 minutes. Only the exact 401 ends a session.
- **The device the host signs as.** A token the core made is offered to the connection only when the host would say the same `host_hello` it says after
  the page named its device: the link records no device, or the signer names it, so a proof-less hello is never sent where proofs are required. The core
  keeps what the page last named (`link-named`: the key tag and the signed public bundle head, nothing secret) and names its signer from it at start.
- **State.** `hands_state` says `session`: `none`, `held` or `signed_out`; the menu bar shows "Signed out" for the last.
