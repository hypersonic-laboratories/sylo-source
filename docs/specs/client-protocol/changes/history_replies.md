# A deep import carries what the other assistant answered

- **PR:** #5257
- **Rules:** 447 amended in place; capability `history_replies` (`CAPS`), no new minor; `MAX_HELLO_CAPS` unchanged (104, now full)
- **Deep-gated:** yes

A deep import (`changes/history_import.md`) sends the person's words, each with `r`, the first 200 code points of the other side's message before it,
which the night pass shows as context and never keeps. So nothing the other assistant said survived an import: a person who asks "what was that
restaurant you suggested?" after bringing in a ChatGPT history got no answer.

On a connection whose server said `history_replies`, a history line may also carry `a`: the other side's answer to the person's message (every message of
the other side after it and before the person's next, joined), folded as `t` is (code fences removed, white space folded) and cut to 4000 code points
(`HISTORY_ANSWER_POINTS`, `historyAnswer`). The last message of a conversation takes the answers that end it. `a` is optional on every line. A body is
still at most 16 MiB: a device leaves out the answers of the oldest messages first until it fits, and never a message of the person's for an answer.
The server refuses a body whose `a` is empty, past 4000 code points or not a string, whole, as for `t` and `r` (rule 452: never cut, never repaired).
A connection whose server did not say `history_replies` never sends `a`: an older server's parse refuses a line with a member it does not know.
A server says `history_replies` only where it reads the answers (lab); in any other mode it leaves it out of the `welcome`, and a device sends the body without them.

What the server does with `a` is not a fact about the person. In lab (the mode staging and production run), the import's reading reads each answer for what the person was told (something suggested, a link, a
number, a list, a plan) and keeps each as a told note (`Note.told`, `docs/architecture/told.md`): sealed with the note like its words, marked outside (another
company's assistant wrote it), and left out of every read of the person's facts. The body is kept and deleted as before (rule 462: its words are never read
back), so `a` leaves with it. A server not in lab keeps `a` sealed with the body and reads none of it.

Nothing about `a` is logged but counts. A connection that did not say `history_replies` meets none of this.
