# An app from the Hub updates itself, and an update that asks for more waits for the person's OK

- **PR:** #4072
- **Rules:** 1087 and 1089 amended in place; capability `pod_app_update` (`CAPS`), no new minor, no new rule number, no new frame; deep-gated; lab only

An app installed from the Hub (`source: "hub"`, rule 1087) follows the Hub's signed index the person's Sylo carries. A newer version that asks for nothing the installed one did not (no new capability, origin, key target, key use or schedule) replaces the installed one when a device connects: its saved rows, files, keys and grants stay, and the person is told nothing; the previous version is kept for `sylo bundle back`.

A newer version that asks for more is kept apart and the installed version keeps running. A connection that said `pod_app_update` is sent, on that app's item in `bundles`, `update`: `version` (the waiting version) and `adds` (1 to 64, each `kind`, `what` and optionally `to`: `use` a capability, `reach` an origin, `key` the label of a key sent to the origin `to`, `keyin` the label of a key let into a request's `body` or `json` (`to`), `run` a function on the schedule `to`). A connection that did not say the capability is sent the item without `update`: the lowering is one entry of `CAP_LOWERINGS`.

The device shows one sheet when the app is opened and `update` is present, listing the adds with Update and Not now. Update sends `app_grant` (rule 1089) with `version` set to the waiting version and the whole set the person allows: your Sylo installs the waiting version first and then keeps the grant, as for any version. Not now sends nothing and the installed version stays. `app_grant` naming any other version than the installed or the waiting one keeps nothing, as before. No new frame and no new rule number.
