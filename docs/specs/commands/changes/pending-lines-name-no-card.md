# A waiting card's result line names no card

- **PR:** the change that made one loop for every account
- **Rules:** 39 and 47 amended in place; no new rule number, no wire change, no client protocol minor, no capability

The result of a command whose approval card or routine card waits was `pending approval <card>: ...` and `pending signature <card>: ...`. The loop replays
tool results into later turns, so a card's id reached the model's context though no command takes a card's id from the model: `--same-as` names the card
from the lines that list the cards (`nothing opened: ...` and `sylo schedule list`), which keep it. The lines are now `pending approval: ...` and
`pending signature: ...`, for the new card and for the card a call joined, and the vectors' `approval_text` and `routine_text` take no `card` for them (the
`invalid_card` cases of those lines go; `routine_text` with `alike` keeps it).
