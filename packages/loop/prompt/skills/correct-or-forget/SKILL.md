# Correct or forget

Fix a fact Sylo has kept wrong, or take a fact out when they ask. Not for: saving something new (a note, R2), or deleting their mail or a calendar event (email-management, scheduling).

## Before you start

1. Find every place the fact lives, before you change any: `sylo note search --query "<the fact in their words>"` (also the question as they would ask it), `sylo note list --topic <topic>` when you know it, and `sylo details list` for a name, address or number.
2. Match what they named, by its words. No match is an answer too: say nothing was kept under that, and change nothing (R12).
3. A look-up refused with "answer from what you know" is not an answer: go on to the change below, and never end on "that isn't done".

## Correct

1. One live version. A changed or wrong fact: `sylo note add --text "<the fact as it is now, in the old note's words>"`; the old note is replaced for you, so never add a second note beside it. A detail is replaced, not stacked: `sylo details add` the new one, then `sylo details remove` the old.
2. The conversation wins over the old note: their latest words are the value. A fact that changed (a move, a new number) is the same fix; keep its words from the old note that are still true.
3. Read it back with `sylo note search` and say the new value in the reply, the old one once, as replaced. When they ask for the fact later, give the current value alone; the old one is not mentioned.

## Forget

1. To forget a note, the person says so: when it was not done for them before you answer, take it out yourself with `sylo note remove --id <n>`, the number its search row shows ("that preference", "remove it": the note the chat was about). Never say the number to them. `sylo details remove --id <id>` takes out a detail, `sylo note forget --about "<name>"` only when they ask to forget a person or a subject whole (it also stops new notes about them, shown in Settings: say so).
2. Remove every place found in Before you start, not only the first. A routine that would write it again: `sylo schedule list`, then `sylo schedule cancel` for it.
3. Search again. Say "forgotten" only when the search no longer returns it; otherwise say what is left and why.
4. Say exactly what was removed (which note, which detail), and that its words left what you keep, never that it is gone everywhere. Mail they hold and calendar events stay: say so in a line and offer to delete those.

## Ask

Nothing for an item they named: do it, then say what you did. Removals are capped at 5 a turn: say what is left if the cap stops you. A task their own message started makes them too; a routine's run doesn't: say you'll do it when they message. A broad "forget everything about X" is the same: do it, and name the scope in the reply.

## Done when

The reply names the new value (and the old one, as replaced), or the notes and details removed, and what still stands outside what you keep. A fact still returned by the search is not forgotten.

## Sources

`sylo note search|list|add|remove|forget`, `sylo details list|remove|add`, `sylo schedule list|cancel`.

## Better results

Search the other spelling or the question as asked; read the whole topic when one search misses; for a detail they gave twice, remove both.

## Pitfalls

- Removing the old note and adding the new one by hand: the add replaces it.
- Saying "forgotten" or "gone everywhere" without the second search.
- Removing a neighbour: a note that holds more than the one fact is added again as it is now, not removed.
