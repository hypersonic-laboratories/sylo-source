# Uncensored mode: a side chat on a third model

- **PR:** #5246
- **Rules:** 1135 to 1142 added; rule 931 amended in place (the category `uncensored`); capability `uncensored` (`CAPS`), no new minor
- **Deep-gated:** yes (a sealed record, a provider key, a Sparks category and the spend path)

A person can fix a new side chat, before its first message, to Uncensored: its turns go to a third model that answers without the usual limits. It is the lab
mode's (staging and local); production never says the capability and refuses the frames, and a place with no pinned zero-data-retention contract for the model has
no control at all.

The frames: `uncensored_get`, `uncensored_accept` (`opId`, `termsVersion`), `uncensored_set` (`opId`, `on`) and `uncensored_chat` (`opId`, `thread`) from the device,
and `uncensored` from the server (`offered`, `on`, `accepted`, `current`, `chats`, and for an answer `ref` and `refused`). A frame carries no words of the person's.

**The record.** The click-through's Continue writes one sealed record in the person's own scope `core`: the terms version the device showed, the time, the
switch and the chats fixed to Uncensored. It is written only from the device's tap; a model turn, a command or the server cannot write or turn it on. It is in the
export and goes with the account. It is asked again when a section the checkbox names changes (`UNCENSORED_TERMS_SINCE`).

**The gates,** in the order the edge checks them: the place offers it, the acceptance exists and is current, the switch is on, the client is not a store build,
the country is on the deployment's list. Each failure is a typed, content-free refusal the device turns into its sheet. A turn of a fixed chat asks for the
Uncensored model every time, after an eviction too, and waits rather than use the turn model.

**The category.** The week's Sparks breakdown (rule 931) has a row `uncensored` for the Uncensored model's own calls. A connection that did not say `uncensored` is
told it as `chat`, folded into any `chat` row, the rows kept largest first, and the total unchanged.

**Store builds.** An iOS or Play build is never offered it, is told `offered: false` and does not list such chats.
