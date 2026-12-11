# Pod apps: an app made by the person's Sylo or installed from a link has an `a-` entry in the record (lab only)

- **PR:** #3136
- **Rules:** 23 (new, claimed in #498); rule 1 (`a-` ids are now used) and rule 4 unchanged; the "Security considerations" line that no command adds, removes or places an app is amended for lab. Deep-gated.

23. **Pod apps** (lab only; no new minor). An app installed from a bundle (the bundle standard; the commands spec, rule 242) is listed in the person's record as `a-<id>` (the bundle's id, so at most 24
    characters, rule 1), at the place its manifest gives, sidebar when it gives none. The person's Sylo is the only writer of the record that is not a device, and for a pod app it writes this and nothing else:
    it adds the one `a-` entry (kept where it is, with the place the person gave it, if the app is installed again), or takes it out when the app is removed. The list afterwards is the list before with that one entry
    added, kept or dropped (rule 4 holds for it): it never moves, hides or removes a first-party or Hub app, never writes `saved`, the soul, the shown manifests, the pins or a grant, and refuses (`limit_reached`)
    an install that would pass the 32 entries rule 4 allows. Removing a pod app, from a command or from a device (`bundle_remove`, client protocol rule 1087), takes its entry out and the person's Sylo clears what it
    kept (rule 17's wipe, for the id the record no longer lists). A pod app has no tool commands and is not a Hub tool app: its entry is kept by the record and nothing else reads it. In the default mode and in production
    no command, frame or desk writes an `a-` entry; a record that holds one is kept as any unknown id is (rule 836).
