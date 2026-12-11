# The live first line and the still line speak the person's language

- **PR:** #5674
- **Rules:** 57 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

The two lines code writes itself as a live `step` of kind `other` while a turn works, the one shown while a plan is made and a task runs ("One moment") and the one a turn says when it has shown nothing for 10 seconds ("Still on it, one moment.", rule 55), are written in the person's language where their settings hold Korean or Spanish, and in English otherwise, as the turn's other fixed first lines already were. They stay ordinary `step` labels: no frame, field or key changes, and a client shows the label as it comes.
