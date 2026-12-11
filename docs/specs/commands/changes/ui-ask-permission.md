# `sylo ui ask`: a card that turns on location or notifications

- **Rules:** no new rule; a new `read` action in the existing `ui` namespace, no new error code, no wire change beyond the client protocol's capability `permission_ask`

`sylo ui ask --for <location|notifications>` (a required flag, one of those two words; anything else fails before it runs with `invalid_flag_value`) is for when the person asks their Sylo to turn on location or notifications, or when your Sylo needs a place or a way to tell them and the device has it off. It changes nothing and asks nothing of the device itself: it prints one line to say what the permission is for and a `sylo-ui` block holding `PermissionAsk("<what>")` for the model to write under its reply (client protocol, change `permission_ask`). The card opens the phone's own prompt when the person taps it; a refusal is theirs, and the model does not write the card again. Output is at most 600 characters. The help page is `sylo ui ask --help`.
