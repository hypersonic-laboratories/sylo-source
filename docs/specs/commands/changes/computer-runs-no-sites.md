# Sites go in `sylo browser`, not code on the computer; a stopped task's work is read, not run again

- **PR:** #5952
- **Rules:** 122 (amended in place) and the ended-tasks line of the turn's context (rule 80's report; amended in place). No command, flag, field, code or new rule number; no wire change.

**`sylo computer run`.** Asked to open sites in your browser, a task ran code on the computer looking for a Chrome to start. The description now says
the computer runs your browser and that sites go in `sylo browser`, not code: "Your computer runs your browser, yours to set up; sites go in sylo browser,
not code: Linux with Python 3, …" (599 characters, under the catalogue's 600). The vectors carry the new help text. A task's prompt adds one line: when
the person asked for your browser, each page they named is opened there, and `sylo web read` is a quick read, never your browser.

**The ended-tasks line.** A task stopped before it replied has no reply in the chat, and the line said every ended task's reply was there. For such a task
the line now says: "Each one was started. One that finished or could not finish has its reply in this chat; one stopped before it replied has none, and
what it saw until then is in its work: sylo task peek gives its id and sylo task read reads it. Answer questions about each from that, never start it
again." A task that replied keeps the old sentence.
