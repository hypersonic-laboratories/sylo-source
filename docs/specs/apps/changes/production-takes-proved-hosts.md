# Production takes a device host that proves itself

- **PR:** #4748
- **Rules:** 14 amended in place (one sentence); no new rule number and no vector changes

Rule 14 tied two things to "an environment that takes no Mac host", naming production: the build compiles Remote out, and the edge offers no `remote` namespace and no Remote frame. Production's edge now takes a device host that proves itself (the client protocol, rule 973), so the two are said apart: a build leaves Remote out when its release table does, which production's no longer does (its builds carry Remote as staging's do), and an edge offers no `remote` namespace and no Remote frame where its deployment takes no device host.
