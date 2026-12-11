# The backups' bucket is in its environment's jurisdiction

- **PR:** #4725
- **Rules:** 180 (amended in place; no new rule number, op, code or vector; deep-gated)

Rule 180 said the edge's store is a bucket in the EU jurisdiction. It is a bucket in the environment's own jurisdiction: the EU's on staging, as
before, and the United States' in production, where each person's Sylo and its key-release object are too. Nothing on the wire changes: the box
never names the bucket, an object or a place, and the route, its token and the sealing are as they were. A bucket's jurisdiction is chosen when
it is made and never changes, so an environment's backups stay in the jurisdiction its first backup was written in.
