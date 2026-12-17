# A rotation on the computer that hosts the person's Sylo

- **PR:** (this PR)
- **Rules:** 258 amended in place (its last sentence); no new rule number, no wire change, no capability, no minor
- **Deep-gated:** yes

Rule 258 said the desktop app starts no rotation. A rotation is made from the home, or with no home (the crypto objects spec's rule 340, step 3), so a person whose Sylo lives on their computer, with that computer at hand, could lock their other devices out only by moving the Sylo back to the cloud first. The desktop app may now start a rotation on the computer that hosts the person's Sylo, and on no other. The rotation keeps that computer under a new id: its keeper takes the kept entry as its own by its keys, and its runtime opens its tunnel again under a ticket naming that id (the home spec's 1.48, rules 42 and 68; the crypto objects spec's change `rotate-from-home`). The desktop app offers it on the computer that hosts, and only once that computer's agent says it carries this (`home_status`'s `carries`, the home spec's rule 49): an agent from before would take the rotation for its computer's removal.

Nothing about the frames changes.
