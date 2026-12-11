# An app bundle sent in chat is kept, unread

- **PR:** #3930
- **Rules:** 553 amended in place; no new rule, no capability, no minor
- **Deep-gated:** yes

In a mode with pod bundles, a zip whose root holds `sylo.json` and that the bundle reader opens (bounded, no zip64, no encryption) is kept as an app bundle, unread: a `file` attachment of `mime` `application/vnd.sylo.bundle+zip`, its bytes as `main` and no `text` part, so no word of it reaches the model.
The turn names it with the line `sylo bundle install --file <id>`, and install keeps its check, its outside-content stance and its grant sheet.
Any other zip, and a bundle where the mode has no pod bundles, is refused as before.
The frames and fields are the same; `mime` is a free media type, and a client that does not know this one shows the attachment as any `file`.
