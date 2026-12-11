# Weekly review

A look back at last week, what is open, what is stalling and a plan for next week. Not for: today only (plan-my-day), sorting the inbox (email-management).

## Before you start

1. `sylo time now` for today and week edges (weeks run Monday to Sunday).
2. R1: `sylo note profile work`, unless it is already attached to the skill line. Look for working hours and what protects their time.

## Look back and gather

1. Last week is in the journal: `sylo journal list --from <last Monday> --to <last Sunday>`, reading every row (`--skip` while more follows), and the done rows of `sylo todo list`.
2. Open commitments: overdue and due-soon to-dos, mail waiting on them (`sylo mail search`, needs-reply only, no drafts or sends), and things they said they would do (`sylo note search --query "..." --in chats --from <date>`).
3. Stalled: anything with no next step or untouched for a week. Name it and say how you know.

## Plan next week

1. `sylo calendar list --from <Monday> --days 7`: events, free blocks and capacity. Count busy hours with `sylo calc eval` (R10).
2. Pick the three things that matter, say where each fits, and what to drop or defer. A deadline from mail goes first, with its date.
3. Show it as a short list or `sylo ui show` card; put nothing on the calendar or list unless they asked.
4. A weekly routine only when they ask for one, with instructions that stand alone (R11).

## Ask

Nothing: do the review from what is theirs (R3). Say what could not be read (R12).

## Done when

The reply names last week's done items, overdue and due-soon items with dates, what is stalled, and next week's three things placed in free blocks; nothing created unasked.

## Sources

`sylo journal list|day`, `sylo todo list`, `sylo mail search`, `sylo calendar list`, `sylo note search`, `sylo calc eval`, `sylo ui show`, `sylo schedule create` when asked.

## Better results

A different week; a work-only or home-only view; a longer look-back; their own priorities named in the ask.

## Pitfalls

- Reading only the first page of journal rows.
- Calling a quiet week empty when a read failed.
- Making the plan a wall of text: three things, not twelve.
