# Each device moves a stated time zone only by its own move

- **PR:** #5885
- **Rules:** none; replaces the one device zone of change `a-stated-time-zone-is-kept` with one per device; no new action, flag, op, code or frame, no capability, no client protocol minor; deep-gated (a sealed record, scope `core`, kind `zone`, id `devices`)

From this change your Sylo keeps, for each of the person's devices, the zone it reported when the person last acted from it (a message, an answer to a card, a routine run now), by the device that signed the connection's session intent. It is sealed in their own object with their other words (scope `core`, kind `zone`, id `devices`), so it outlives the connection and a wake, and the most recently reported devices are kept; a device the person removes is dropped from it.

While a zone the person said is kept, a device moves it only when it reports another zone than it did the last time they acted from it: a device's first report only records it (a laptop left on UTC beside a phone in Vancouver), and the same zone again moves nothing. A device whose own zone changed has moved with them: the zone they said is taken away, and their devices are the truth again until they say one. A connection that sent no session intent names no device, is recorded nowhere, and moves nothing while a zone they said is kept. The zone the stating message's device reported is no longer kept beside the zone they said; a value sealed with it is read as the zone alone. After a wake, a device that acted while the keys were away moved them only when its own zone differs from the one kept for it.

With no zone said, the person's zone follows the device they act from, as before.
