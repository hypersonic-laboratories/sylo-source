# A card in the chat that opens the phone's prompt for location or notifications

- **PR:** #6013
- **Rules:** none new; capability `permission_ask` (`CAPS`), no new minor and no new rule number

The `sylo-ui` catalogue gains `PermissionAsk("location"|"notifications")`: one argument, a string that is one of those two words, no action. Like `Connect` and `Import` it is drawn by the device in its own words and its tap is the app's own, never the block's. It holds one button, "Turn on", and a "Not now" that only closes it; nothing is sent to your Sylo for Not now.

Turn on on a phone asks the OS for the permission the card names. For `location` the device then reads one coarse position and sends the same `place_set` the guided start's place step sends (the city, region and country alone; the position is never kept or sent). For `notifications` the device asks the OS and, once it is allowed, registers its push token as it does after any other ask. Where the OS will not show its prompt again the button opens the app's page in the phone's own settings. A card for a permission already held draws as "On" and asks nothing. Where a device has nothing to turn on (the web has no notification registration and no geocoder), the card says to open Sylo on a phone and draws no button.

A person who declines is not asked again by the card, and no card is written unasked: the guided start writes one `PermissionAsk("notifications")` under its place ask (lab), and otherwise only `sylo ui ask`, run when the person asks in their own words, tells the model to write one. The model never decides a permission: only the person's tap on the OS prompt grants it.

A connection that did not say `permission_ask` reads a block that holds the card as its plain text ("You can turn on location in Settings."), lowered with the block's other capability-gated components.
