# `sylo people`: contacts, a request, a question, and what came

- **PR:** #6305
- **Rules:** 279 to 282 (new); rules 37, 192, 193 and 195 amended in place; a paragraph in the Security considerations. Text only
- **Deep-gated:** yes (another person's words reach a model, in one place)

Multiplayer phase 2, step 2a (the people spec, [`../../people/v1.md`](../../people/v1.md), version 1.8). A person says "ask Jack to bring
the tent" and their Sylo sends it.

**`list`** names the contacts, by the name each wrote on their card and the Mepedia page linked to them. **`tell`** and **`ask`** keep an
item to be sent and its card in the chat: no approval, in any work, with the day's reach as their only bound. Two contacts of one name send
nothing and are both named. **`withdraw`** takes one back.

**`inbox`** is the one place a contact's words reach the model that works for the person. Any work the person asked for may read it, a
routine and a task included, as it may read mail. Its result is quoted outside content. It is not kept as history, as the results of `vault`
and `details` are not: no replay, summary, notebook or trace holds it, and the sealed checkpoint of the work that read it goes when that
work ends.

**The risk that leaves.** Two people's routines that each read and write can answer each other, bounded only by their schedules and the
day's reach.

**No command answers a card.** An answer is the person's own tap or typed words, by decision of the product.

**A to-do or a reminder made from a contact's card** is listed by its fixed words, `A contact's request`.

**What it costs.** One line of the index and nothing else in the prompt; the manual prints when asked for.

**What it doesn't do.** It holds nothing and asks nothing again because of what the work read (`AGENTS.md`, "No new restrictions").

**Tests** (with the code): `inbox` in a turn, a task and a routine, and after each the marker of the people spec's rule 71 in no stored row,
summary, notebook, trace or later input; a `tell` beside it kept in the record; a run cut off by a restart, whose checkpoint holds the
result and is deleted at its end; a name two contacts share; a text of 59991 bytes and one more; the same answer of `tell` whatever the
receiver's Sylo does.
