# What the person asks their Sylo to keep reaches core memory by their next conversation

- **PR:** #4573
- **Rules:** none added; 372 amended in place (when the review of core memory runs); no wire change, no capability, no new minor
- **Deep-gated:** yes

A note kept, or its words changed, in a turn the person's own message started (`sylo note add`, `sylo note edit` with new text) brings the review of core memory forward to the next quiet moment (a minute after the conversation goes quiet), where it would have waited for the tenth turn of the person's own since its last pass. The review reads what the person said since its last pass, as every review does, never the note; one already due keeps its time; it is held to the same day's calls and spend, and asks nothing where core memory is off. A note kept by a sweep, an import, a task, a reaction's turn or the person's own device does not bring it forward.

Before this, a fact the person asked to keep ("remember I'm allergic to shellfish") was a note at once and reached core memory only at the review's tenth turn, so for a person with many notes it could be out of view in the next conversation, where the brief carries only some of them. Hermes Agent's turn writes such a fact to memory at once.
