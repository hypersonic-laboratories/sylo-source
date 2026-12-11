# `sylo bundle back` returns an app the Hub updated to the version before

- **PR:** #4072
- **Rules:** 242 and 243 amended in place; no new rule number, no new minor.

An app installed from the Hub updates itself (the client protocol, rule 1087; the hub spec, rule 29) and the version it replaced is kept: one only, counted in the pod's room. `sylo bundle back --id <app>` (gate `write`, only the person's own words with
nothing from outside read, as `remove` and `--replace` are) swaps the installed version with that one. What the app kept (rows, files, keys) and what was allowed stay; a grant is read against the version now installed, as it is after any version. The
Hub's updates then leave the version that was left, and every one below it, alone; a higher published version updates the app again. An app with nothing to go back to is refused `not_found`. `sylo bundle list` says, after an app's line, when it was updated
from the Hub or went back, and that an update that asks for more waits for the person's OK in the app. Where the account's mode offers no bundles the command does not exist.

`sylo bundle install --url` also takes a Hub page link (`https://<host on sylo.im>/hub/page?id=<entry>`): the link is read as an entry id and never fetched, and the files are those of the signed index the build carries (the hub spec, rule 29), checked again by the bundle standard, with the source `hub`. An id the index does not carry is `not_found`. Like any link it is outside content for the work that installs it.
