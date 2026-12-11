# Catalogue connect: any app of the Composio catalogue connects from a device

- **PR:** #5242
- **Rules:** 1143 to 1145 added (1146 and 1147 held, unused); capability `catalogue_connect` (`CAPS`), no new minor
- **Deep-gated:** yes

The `connectors` frame names which sign-in kinds of Composio's catalogue this deployment connects and which ids are switched off (rule 1143), a device offers Connect on a row of its own
build's catalogue accordingly (rule 1144), and a `Connect` card whose id is a catalogue row draws that row (rule 1145). The connect itself is `connect_account` as it was (the connectors
spec, rules 132 to 141). A connection that does not say the capability is never sent the member.
