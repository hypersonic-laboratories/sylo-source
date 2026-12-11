# A person's message may say it came over Slack

- **PR:** #5410
- **Rules:** capability `slack_via` (`CAPS`), no new minor; the `person` message of a `message` frame and of a `messages_page` gains the optional member `via`
- **Deep-gated:** no

The Slack gateway lets a person message their own Sylo from Slack. Those words are the person's, but they did not come from one of their devices and no device key stands behind them, so they are not the owner's own turn. The server marks such a message with `via: "slack"`: the one member, set by the server's own admission seam and never by a `send` (a `send` is a strict object and refuses it), kept in the sealed record of the message.

With the capability `slack_via`, a `message` frame of the person's and a person's message in a `messages_page` carry `via` when the words came over Slack. A connection that did not say `slack_via` is sent them without it. No other frame carries a person's message.
