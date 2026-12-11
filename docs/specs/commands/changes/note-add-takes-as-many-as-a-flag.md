# `sylo note add` takes as many facts as a flag may be given

- **PR:** #5816
- **Rules:** 113 amended in place; no new rule number, action, flag or code, no wire change, no client protocol minor

`sylo note add` took `--text` and `--importance` up to twenty-five times each, a count of its own that only made a longer list of things to remember take a second call. Each takes them now as many times as any flag may be given (100, rule 3), and the action's output room is 1600 characters, so the result still names the id of every note it kept. Each fact is still checked and kept as a note of its own, in order, as before.

- **Help page.** `--text` and `--importance` say `up to 100 times`, and the output `up to 1600 characters`; the vector `describe-note-add` follows.
