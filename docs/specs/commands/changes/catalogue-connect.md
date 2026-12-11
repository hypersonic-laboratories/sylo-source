# Offering an app of the catalogue with a Connect button

- **PR:** #5242
- **Rules:** 272 and 273 (new: `sylo app add --app`, in a mode that carries the lab capability `catalogue-connect`); one new hidden action, no new code, no wire change, no client protocol change beyond the connectors spec's. In every other mode `app` is as it was and a line naming `add` fails with `unknown_action`.

The action finds the catalogue row a person's words name and owes its Connect card, as a not-connected finding of `sylo app search` does; it connects nothing and calls no provider.

**Security considerations.** The command reads no data of the person's and holds no key; it only names a connector id from the recorded catalogue, which the app then offers on a card the person taps. A name that fits no row, or a row that needs a key, owes no card. Connecting stays the person's tap and the provider's own sign-in page.
