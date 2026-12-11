# A declined card is their answer: not offered again unasked

- **PR:** the bench's 500-prompt run (`tools/src/bench/smoke.json`, approval-test-send-declined)
- **Rules:** 41 amended in place; no new rule number, no wire change, no client protocol minor, no capability

After the person declined a test send's card, the next turn answered "You declined it, so nothing went out. Want me to send it again?"
with a "Yes, send it again" button. The declined outcome named the action and nothing more, while a declined confirm card (rule 73) already
carried a hint. The declined outcome now carries the hint `Don't run it again or offer to unless they ask for it. Tell them it wasn't done.`
