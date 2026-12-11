# A booking's id shows in an address of the site the page is on

- **PR:** #5986
- **Rules:** 35 (the masking step amended in place; no new rule number, op, argument, error code or flag, no wire change, no box minor bump; deep-gated)

Rule 35 masked every uuid as a secret-like run, so a site's own links to a booking, an order or a screening read
`https://www.filmstaden.se/bokning/kop/[secret]/`. A task asked for booking links handed the person placeholders (BU Bench V2.1, Filmstaden). From this
change a uuid is shown in one more place, and only there:

- **Only a link's address, on a page that is no step of a sign-in.** The site is given to two writers alone: the links' addresses of `observe` with
  `links` (rule 199), and the addresses `extract` reads (rule 198). Every other text of the page (names, values, titles, the page's own address, the
  navigated line) is masked as before. `observe` gives it only when the box finds no secret-class field in any frame of the tab, and the page shows no
  password field, no field their device fills (a username's included) and is no identity page. `extract` gives it only when the top frame holds no
  secret-class or password field and none their device fills, no frame of the tab holds a secret-class field, and the page is no identity page.
- **The address is of that site.** An `https` address that starts a word of the text, on that host or the same host with or without one leading `www.`,
  on the host's own port. An address on another host, one written inside another's path or query, one behind a user name, and one over `http` show
  nothing.
- **The uuid is a whole segment of the path.** 8, 4, 4, 4 and 12 hex characters with hyphens between, all lower case or all upper case. A uuid with
  anything beside it in its segment (`<uuid>.pdf`), in a query's value or in a fragment is masked; so is any other long run on the site.
- **The path words no sign-in, reset, invitation, hand-over or standing link.** None of Notion's words (change
  `document-addresses-and-plain-codes`: `login`, `signin`, `signup`, `invit`, `join`, `reset`, `recover`, `forgot`, `password`, `confirm`, `activat`,
  `accept`, `redeem`, `unsubscribe`, `token`, `code`, `sso`, `session`, `auth`, `magic`, `api`, `native`, `verif` anywhere), none of these starting a
  word: `shar…`, `claim…`, `transfer…`, `download…`, `dl`, `key(s)`, `secret(s)`, `private`, `grant(s)`, `gift…`, `referr…`, `…hook(s)`, `feed(s)`,
  `ical`, `ics`, `unsub…`, `opt-out`, `callback(s)`, `otp`, `2fa`, `mfa`, `approv…`, `consent…`, `cancel…`, `reschedul…`, `preference(s)`, `embed…`,
  `public`, `guest(s)`, `file(s)`, `attachment(s)`, `pay…`, `access…`; and no segment of one letter alone (a redirector's or a mail's short link).

What this risks, said plainly. A uuid in an address is often a capability: the address works for anyone who holds it, with no session (a webhook, a
calendar feed, a share or download link, an unsubscribe or magic link). Shown to the model, such an address can be carried off the site, by a mistake
or by a page's injected words, which is worse than the model following it. The rule narrows that to links on the site the task is on, on a page with no
sign-in step, in a path with none of the words above: what a booking, order or screening link looks like. A link a mail or another site shows stays
masked. What is left: a site's own capability link in a path with no telling word (`/bookings/<uuid>` that opens a booking without signing in), which
the model can now read and repeat. In the extension the pages are the person's own signed-in sites, so this holds there too. As before, the masking is
the backstop, never the boundary.

The picture cover of rule 183 is unchanged: it reads text without a site, so such an address is still covered when drawn. The cloud box and the
extension run the same code; the device host's own masking is unchanged.
