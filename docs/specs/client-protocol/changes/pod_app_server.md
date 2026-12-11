# The keys of an app that runs code on your Sylo, typed on a device

- **PR:** #3188
- **Rules:** 1090 added; capability `pod_app_server` (`CAPS`), no new minor
- **Deep-gated:** yes

An app that runs code in the pod (the bundle standard, rules 40 to 43) may declare keys the person types in for it: a sign-in file, a token. A device that speaks `pod_app_server` shows the app's Keys sheet
and sends each key once with `app_secret_set` (`app`, `name`, `value` of at most 8 KiB), or takes it back with `app_secret_clear`; both are a full device's alone, and a connection that did not say the capability
is refused them as `unknown_frame`. Your Sylo seals the value and answers every device with `app_secrets` (`app`, then for each declared key its `name`, `set`, `at` and the last four characters `tail`). A value is
in no frame but `app_secret_set`, in no log and in no later answer. Lab only: a Sylo whose mode does not offer bundles keeps nothing and tells nothing.
