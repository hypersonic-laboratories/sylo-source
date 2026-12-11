# Files and the Drive's use write sizes in decimal units, GB past a GB

- **PR:** #2340
- **Rules:** 134 and 235 (amended in place; no new rule number, action or flag)

`sylo files usage` wrote a size in KB of 1024 bytes and MB of 1048576 and went no further, so a plan's 100 GB (decimal, as a plan's storage is sold
and the app's Drive writes it) read `95367.4 MB`, which a reply then turned into "about 93 GB". A file's line (`sylo files list`, `info`, `move` and
the lines other actions give for a file) and `sylo files usage` now write every size in one decimal system: bytes below 1000, and otherwise KB, MB
or GB to one place, each unit 1000 of the one before, in the first that writes it under 1000 once rounded, and GB past that. The plan's 100 GB reads
`100.0 GB`, and a file of 1258291 bytes `1.3 MB` where it read `1.2 MB`.

The text of rule 134 that read "`<size>` is rule 96's, in bytes, KB or, from 1048576 bytes, MB, to one place." reads, from this change: "`<size>` is
in bytes below 1000, and otherwise in KB, MB or GB to one place, each unit 1000 of the one before (decimal, as a plan's storage is), the first that
writes it under 1000 once rounded, and GB past that."; and rule 235's "Sizes are rule 96's." reads "Sizes are written as rule 134's `<size>` is."
