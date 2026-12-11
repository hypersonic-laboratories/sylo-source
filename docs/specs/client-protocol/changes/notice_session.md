# A notice about a coding session names the session

- **PR:** #2474
- **Rules:** 847 (amended in place; no new rule number, no client protocol minor); backend API spec rule 111 (the notice's members); deep-gated

Capability `notice_session`. The notice of a coding session that waits (`A coding session is waiting for you.`, `A coding session needs you at your computer.`; rule 847) may carry `session`, a member of a `card` notice alone: the key the session is opened by in Remote (`/remote/<key>`), either a run of the person's Sylo (`r` and 16 lower-case hexadecimal digits) or a session a computer listed (a lower-case UUID). Any other value is not a key, and a notice that holds one does not parse. It is in the sealed notice only: the push the push service carries still holds the kind, the notice's id and the envelope (backend API spec, rule 109), so what a push service or the backend sees does not change and no key or id of a session goes in the clear.

A notice is one envelope for all of the person's devices and a device that does not know a member of it cannot open the notice (it draws the fixed words, and a tap opens the chat). So your Sylo seals `session` in only when every device the newest head lists has said `notice_session` in the `hello` of its last connection that opened a session (`session` intent); a device it has not heard from since, or one that did not say it, makes the notice exactly what it was: no `session`, and a tap on it opens the Remote list. Nothing else of the notice changes: its words, its `ask` (`code` and base 36 digits), the one notification a minute for each run or session, and the ask's own window.

A device that reads `session` opens `/remote/<key>` when the notification is tapped; a key it cannot read as a session key is left out and the tap opens the Remote list, never a guess.
