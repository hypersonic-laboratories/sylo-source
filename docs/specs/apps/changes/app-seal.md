# An app's folder is sealed under a key of its own, and Clear destroys it

- **PR:** #3224
- **Rules:** 12 and 18

Rule 12 no longer says an app adds no key: the person's Sylo keeps one folder key for each app that has kept anything, in one record of the kind `app-key` in `core`, and
that key is never the app's. Rule 18 says an app's saved items and files are each sealed under that key inside the ordinary envelope (crypto objects spec, rule 302), that the
key is made the first time the app keeps something and destroyed, in the step that deletes the app's items and files, by Clear, Remove and a withdrawal, so a copy of the
data left anywhere (a delayed delete at the backend, a package, a replayed change) cannot be opened again, that data opens only for the app it was sealed for, and that Save
its files to Drive copies each file out sealed as the person's own. The lab makes it on staging and locally only; a Sylo that does not make it seals as before, and reads
what was kept before as it always did. The Drive's words and the app's calls are unchanged.

## What this leaves open, stated plainly

- **A file delete held back.** When a file's delete cannot be done now (no key held, the backend out of reach), Clear answers `unavailable`: the app's folder key and its saved
  items stay as they were until the next pass retries the delete, and only then are they destroyed, so no file is ever left under a key that is gone. Until then the Clear
  has not happened, and the person is told so. Save its files to Drive answers `unavailable` in the same way when a copy could not be made, and the app keeps what was not copied.
- **Copies from before.** Saved items and files written before this change, and every copy of data made while a Sylo did not make the seal, are sealed under the person's own
  keys alone: Clear and Remove delete them but do not make a copy taken earlier unreadable. This holds on staging and locally only, where the seal is made; production
  keeps today's sealing and has no such copies to speak of.
- **Restore.** `AppSeal.restore` (the rule that takes the highest version of a key record the backend holds) has no caller in production yet, because nothing restores an
  `app-kv` or an `app-key` record from the backend today; it is tested and waits for that restore to exist.
