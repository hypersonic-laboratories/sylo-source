# The guided start asks where the person is based

- **PR:** #3941
- **Rules:** none new; capability `opening_place` (`CAPS`), no new minor and no new rule number; reuses rule 994's `place_set`

The guided start (rules 284 to 296) ends its import step on "What's first on your plate?". Where the account's mode asks it, a third step follows the import step and asks where the person is based, so the Morning plan has a place from the first day. It is a step of the lab mode alone (`LoopMode.openingPlace`): production refuses the modes that set it, and the default mode's opening is as it was.

On a connection that said `opening_place`, and only when the connection that started the opening said it:

- The `onboarding` frame may hold one more optional member, `place`: `open`, `asked`, `set` or `skipped`. It is present only for a start that asks the place; a start begun without it never has it.
- `onboarding_answer` may name the step `place`. Its `skip` is the card's Not now: with the place `asked` it is `done` and the step is `skipped`, otherwise `settled`. No new outcome or code.
- A fourth message follows the import step's end. With the place step owed, beats 7 and 9 leave out "What's first on your plate?", and three beats follow:
  - beat 10, after beat 7 or beat 9: "One more thing: where are you based? I use it for local answers, like the weather in your morning plan, places nearby and your time zone. You can also turn on notifications, so I can tell you when something needs you. Both are optional, and you can change them later in Settings." with the `PlaceAsk()` card and, in a block of its own beneath it, `PermissionAsk("notifications")` (change `permission_ask`); `place` becomes `asked` with it;
  - beat 11, after a `place_set` with words while the step is `asked` (rule 994, unchanged): "Thanks! Every morning at 7:30 I'll send you a plan for your day, and through the day a short heads-up when something needs you. You can change both in Your Sylo, under Routines. What's first on your plate?"; `place` becomes `set`;
  - beat 12, after Not now: "No problem, you can tell me anytime. What's first on your plate?"; `place` becomes `skipped`.
  Korean and Spanish say the same beats in their own words.
- `PlaceAsk()` is a component of the `sylo-ui` catalogue (`Place` is the catalogue's spot): no arguments, no action, drawn by the device in its own words like `Connect` and `Import`. It offers Enable location (a phone only), Type it in and Not now. Enable location asks the OS for foreground location (Android: coarse), reads one position at the lowest accuracy, names it with the phone's own geocoder and sends `place_set` with the city, region and country alone; Type it in sends what the person typed. The position, a street and a postcode are never kept or sent.

The words of a place are the person's own, sealed as the routines page's are (`PlaceKeeper`, `by: "you"`). The prompt of a turn says nothing more of the guided start than it did.

A connection that did not say `opening_place` is sent the `onboarding` frame without `place`, and a block that holds `PlaceAsk()` reads as its plain text; the lowering is in `CAP_LOWERINGS`, and a frame the client kept is read back whole (`rereadOwn`). A start begun on such a connection never asks the place. A marker kept before this change (four or five elements) reads as a start with no place step.
