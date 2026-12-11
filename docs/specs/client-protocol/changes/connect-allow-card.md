# A Connect card that turns a connected app's level on

- **PR:** #5792
- **Rules:** none added; 291 amended in place; no capability, no new minor (a `Connect` id of a new form, which an older device draws as an id it doesn't know)
- **Deep-gated:** yes

When an action is refused `level_too_low` (the commands spec, rule 44), for a draft or a send from a mailbox connected to read, say, the reply that answers the person ends with a
`Connect` card whose id is `allow-`, the app's id and the level the action needed (`allow-gmail-draft`, `allow-outlook-act`), written by your Sylo and not left to the model, as the
card for an app that isn't connected is (rule 291). The refusal's hint tells the model the card is under its reply.

**The card.** A device that draws it says what the level lets your Sylo do with that app, and its one tap opens the app's Permissions (rule 799): the switch, its presence-key
confirmation and its result are the ones already there (rules 797 to 799), so nothing is turned on by the card itself and no new frame is sent. A browser's companion, which can't
change a level (rule 797), says to turn it on from the person's phone or computer. A level the account's grant doesn't cover is offered there as connecting the account again, as
before.

**Older readers.** The id is a `Connect` id like any other (a lower case slug of 2 to 32 characters), so a device that doesn't know the form draws it as an id it doesn't know: a tap
that opens its Connectors list. A reader that can't draw the block reads `Let your Sylo write drafts in Gmail: Settings → Connectors → Gmail → Permissions.` (or `send and make
changes` for `act`), in place of `Connect … in Settings → Connectors.` (rule 275).
