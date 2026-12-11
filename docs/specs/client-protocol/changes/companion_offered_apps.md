# A companion may add Music

- **PR:** #5135
- **Rules:** 253 and 836 amended in place; capability `companion_offered_apps` (`CAPS`), no new minor
- **Deep-gated:** yes (what a keyless companion may write to the sealed record of apps)

A browser's companion may add an app of `OFFERED_APPS` (today `music`) to the record of apps. That entry grants nothing: an offered app's commands are in the catalogue whether the person added it or not (apps spec, rule 30), so listing it is a placement, which a companion already may do.

Everything else a companion may not do stays a full device's word, on a connection that said the capability as on one that did not: adding any other app (Remote, a Hub app), any `shown` hash, and any change to the soul (`soul`, `soulOff`). The check is one function, `addsOrChangesSoul`, read by the client before it sends and by the server before it keeps. A connection that did not say the capability is refused `device_required` for an add of Music, as before.
