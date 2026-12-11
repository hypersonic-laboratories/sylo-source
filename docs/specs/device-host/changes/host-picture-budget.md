# A transcript's thumbnails have a budget of their own, apart from the person's file opens

- **PR:** #2886
- **Rules:** 116 amended in place (item 6, the count of first parts); no new op, code, frame or capability; no client protocol minor; not deep-gated

A thread that holds several messages of eight pictures took one token of the session's 20-a-minute file-open count for each picture's first part (`code_session_picture`), exactly as `code_file_read` does. Three messages of eight were 24 opens, so the 21st thumbnail was `rate_limited`, and the person's own tap on a file right after was refused too ("You've opened a lot of files just now").

**Two counts, both bounded.** The count of file opens is unchanged: at most 20 first parts of `code_file_read` per session or run in a minute, one token back every 3 seconds. `code_session_picture` no longer takes from it. Its first part takes from a count of its own for the session: a burst of at most 48 (six messages of eight pictures, above the 40 pictures the person's device keeps), one token back every second. The 49th in a burst is `rate_limited`, and a quiet minute fills the count again. A file open spends no thumbnail and a thumbnail spends no file open. Later parts of either op are not counted, as before.

**Same bounds on the number kept.** Both counts are kept for at most 64 sessions and runs by the same rule: past it the counts that have fully refilled are let go, which changes nothing for them, and then the one asked of least, never the lot. Cycling through more sessions than are kept is no way round the limit of one of them. The read set itself stays what it was: only the pictures a transcript lists (line, n).

**Needs a desktop release to reach a Mac (batched with the host-side change of the retry work).**
