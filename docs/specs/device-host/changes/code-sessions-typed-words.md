# A session list says which sessions take only the words the person types

- **PR:** #2889
- **Rules:** 63 and 64 amended in place (`code_sessions` takes an optional `words`); the op tables (arguments) gain `words`; no new rule number, op or code; no client protocol minor and no capability (an argument of the host and edge link, like `last` of `code_session_read`); lab behaviour of the Remote edge only

Sylo learned that a session refuses its words (rule 64) only by trying to send. `code_sessions { limit, words: true }` adds `, typed words only` to the line of a session that is **known** not to be guarded, before `, in <folder>`: `- <id> <state>, last active <n> minutes ago, typed words only, in <folder>: “<name>”`.

- **Known.** The send's own answer: the same `guarded` read, with the same `added` (the folders the person lets this host change), now told in three ways: guarded, unguarded (the mode does not ask, or a folder added to it is one this host may not change), or not to be told (the mode or the added folders can't be read). Only the second is marked. An unknown session stays unmarked and the send decides. Each marked session's socket is confirmed on its own; the answer is never shared between sessions.
- **Which sessions.** A live (not ended), readable session in the list. An ended or unreadable one takes no message, so it is never marked.
- **No `words`, no change.** A call without `words` is answered byte for byte as before, and a host that predates the argument answers `invalid_args` to it (the edge lists again without it and remembers per connection).
- **Never a permission.** The marker only ever adds a refusal before the host. It permits nothing: `code_session_send` still finds the session guarded or refuses it `not_allowed`, whatever a list said.
- **Cost.** A listing that marks reads each live session's transcript for its mode and added folders; those reads are kept while the file is unchanged (length, modified time and inode), so an idle host's repeated listing costs what an unmarked one does.
