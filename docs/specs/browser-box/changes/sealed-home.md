# A backup no device opens is kept, and the start runs without it

- **PR:** #5966
- **Rules:** 180 (amended in place; no new rule number, op, error code or flag, no wire change, no box minor bump; deep-gated)

A start whose newest home backup no device could open (the person's phone asleep, a web-only session, an account whose devices hold no `workspace`
epoch) ended every computer call and coding run as the computer's files being sealed, at each call, until the account's box state was purged.

- The wait for a device's `workspace` intent is made once for a start. When none signs, the start settles on its own home and the call or run goes on.
- The backup's record and object are untouched: not opened, not wrapped, not listed, not swept. The start is held: it makes no backup, so a fresh
  home never replaces the unopened one as the newest.
- A later start where a device signs restores that same backup and backs up as before. An account purge still deletes it.
- A rewrap the core refuses for a moment (`wrong_recipient`) still ends the call as the files being sealed, and is tried again at the next call.
