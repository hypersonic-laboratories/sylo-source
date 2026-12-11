# Community entries, a signer host, a live head and withdrawal that stops a pod app

- **PR:** #4396
- **Rules:** 5, 7, 10, 17, 18, 19 and 28 amended in place (hub 1.10; no new rule number, no new major, no crypto or vector change)

Entries may also come from `community/` of the public source repository, merged by automatic checks or by a maintainer, and the Hub stays in format v1 with the keys it has.

- **Rule 5:** a Hub key's private half is kept offline by the code owner, or loaded only into the signing service on the signer host (`apps/hub/SIGNING.md`); never in CI, a runner's user, a Worker, the backend, a container, a log or this repository. `keygen` and `sign` keep refusing when `CI` is set.
- **Rule 7:** a Sylo looks for a newer head when it needs the index and then at most every 5 minutes; a device reads the Hub through its Sylo (client protocol, capability `hub_live`). Unchanged: never accept a lower (generation, `seq`) than the one held, kept per person by the Sylo; a failed fetch keeps what is held; nothing held uses the seed; rule 8 for an expired head.
- **Rule 10:** `by` stays `Sylo`. New optional members `author` (the GitHub login at the entry's first merge), `review` (`sylo`, `checked` or `maintainer`) and `report` (the https address of the report). For `review: "checked"`, `reviewed` is the date the checks passed. An older reader ignores the members (rule 15), so the core's `check_entry` is unchanged and still refuses any other `by`.
- **Rule 17:** entries also come from `community/` of the public repository at its `main`; the build applies every rule of this spec to them.
- **Rule 18:** heads are signed by the signing service on the signer host, one signer per environment; `seq` is one more than the higher of its own counter and the live head's.
- **Rule 19:** a seed is a byte-exact copy of a published live head, index and blobs; the build check is that it verifies (expiry aside), matches its hashes, and that the content builds cleanly. A content change needs no signature in its pull request.
- **Rule 28:** extended to a rule 29 pod app: a withdrawal of the hash of an installed pod app's zip stops it and deletes it with its keys (apps spec, rule 21), after the update pass.
- The extension-points line "authors other than Sylo need a major" now reads "remixes, ratings, paid entries and publisher keys need a major".

A reader older than 1.10 ignores the new members (rule 15). The person's Sylo sends community entries only to a device that speaks `hub_live`, so an older app keeps reading its seed and never sees them.
