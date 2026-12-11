# A Hub app says how it is doing, and stands paused when its day of AI calls is spent

- **PR:** #2564
- **Rules:** 837 (amended in place; no new rule number, no client protocol minor); apps spec rules 18 and 21 (`docs/specs/apps/changes/app-status.md`)

Capability `hub_says`. In the `apps` frame's `hub` (rule 837), an entry may carry two things a connection that did not say `hub_says` in its `hello` is never sent:

- `state: "paused"`: the app's UTC day of AI calls is spent, and it stands paused until the UTC day ends. A run that works does not clear it; `held` and `off` win over it, and it wins over `failing`. A connection without the capability reads such an app as `running`.
- `says`: the app's own words about how it is doing, one line of 1 to 80 code points of plain text, set by the app with `sylo.status.say(text)`. The person's Sylo keeps it in the object's memory only (never in storage, the record, the backend or a log), clears it when the app is removed, held, withdrawn or updated and after 24 hours, and shows it as the app's words (a device draws "Title says: text" as plain text, with no link or markup). A connection without the capability is sent the entry without `says`.

No minor changes: the minors closed at 1.273. The lowering is one entry of `CAP_LOWERINGS` (`hub_says`), applied by `encodeServerFrame` with the connection's `Speech`. The app's page on a device shows `paused` as "Paused until tomorrow: it made more AI calls today than an app should."
