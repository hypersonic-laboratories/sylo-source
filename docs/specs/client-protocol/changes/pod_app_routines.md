# The schedules of an app that runs code on your Sylo, signed when it is allowed

- **PR:** #3316
- **Rules:** 1094 added; capability `pod_app_routines` (`CAPS`), no new minor
- **Deep-gated:** yes

A pod app may declare schedules (the bundle standard, rules 40 and 41). The grant sheet's Allow is the person's consent to them: the device that allows the app builds, from the manifest it verified,
the routine each signed-form entry asks for and signs it with the presence key, then sends it with `app_routine` (`app`, `version`, `run`, `intent`). Your Sylo builds the same routine from the manifest it holds and keeps
the intent only when they are equal. It answers every device that said the capability with `app_routines` (`app`, then for each entry `run` and `state`). No routine card is opened. A connection that did not say
the capability is refused `app_routine` as `unknown_frame` and is sent no `app_routines`; a companion is refused it with `device_required`. Lab only: where the mode offers no bundles nothing is kept. A listed routine of an app carries `app: true` to a connection that said the capability, so a device renews and deposits it like any routine; a connection that did not is not told it.
