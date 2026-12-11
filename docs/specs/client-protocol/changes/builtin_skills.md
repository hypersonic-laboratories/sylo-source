# The skills built into your Sylo, listed and switched off or on from a device

- **PR:** #3442
- **Rules:** 1096 added; capability `builtin_skills` (`CAPS`), no new minor
- **Deep-gated:** yes

The skills built into your Sylo can be turned off by the person. Your Sylo lists them with `builtin_skills` (`on`, then for each its `id`, `title`, `subtitle`, `asks`, `needs`, and `off` or `replaced` when true)
in the sync of a connection that said the capability, and again to every such connection after a change. A device turns one off or back on with `builtin_skill_set` (`id`, `on`); a full device sends it, and so
does a companion on a connection whose welcome named `pod_apps_any_client`, as `bundle_remove`. A companion otherwise is refused it with `device_required`, and a connection that did not say the capability with
`unknown_frame` and is sent no `builtin_skills`. A set that kept nothing is answered with `refused: true` to its sender alone. Lab only: where the mode offers no bundles nothing is kept and the list says `on: false`.
Turning one off narrows what your Sylo reads and needs no approval.
