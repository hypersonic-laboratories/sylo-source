# Core memory may hold what is sensitive of the person

- **PR:** #4552
- **Rules:** none added; 372 amended in place (core memory is not held to it); no wire change, no capability, no new minor
- **Deep-gated:** yes

The code owner's decision: memory keeps any fact the conversation grounds, as Hermes Agent's does, and blocks only injections and secrets written out. Rule 372 keeps a sensitive fact out of every prompt, and that kept an allergy out of the one memory that is always in view.
From this change core memory (the commands spec, rule 245) may hold what is sensitive of the person: a condition, an allergy, a medicine, money, family, belief. Your Sylo writes it from the person's own words in their own turn, and its review reads the person's own messages that say such things; where a deployment offers core memory (`CORE_MEMORY`), a lab-family prompt carries the lists in the conversation and in a task, never in a browser task.
Nothing else of rule 372 changes: a sensitive note is still kept from the article writer, the filing model, the notes index, the brief, routines, proactive runs, the Feed's planner and the Journal, and recall still holds none. Core memory reads no note, so no sensitive note reaches a prompt through it; the review does read the person's own message that such a note rests on, as it reads their others.
A write whose words have the shape of a secret in itself is refused: the number of a card, an account or an id, a code or a password with its value, an exact address, an email or a phone number. Those stay in Personal Info and the vault, as rules 827 to 835 hold them. The check reads shapes, so it refuses what has one and proves nothing of words that have none.
