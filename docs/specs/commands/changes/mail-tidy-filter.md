# `sylo mail tidy` and `sylo mail filter`

- **Rules:** none new (no wire change, no client protocol minor or capability; deep-gated: it writes to a person's mailbox through the connection)
- **Superseded in part:** the connected-account refusal this names was removed by `lab-browser-any-site` (2026-12-03)

Two write commands on `sylo mail`, served by a Gmail connection at the `act` level and by no other provider yet (an Outlook account is told so).

**`sylo mail tidy`** changes the messages a search finds, or messages by id (`--id`, repeated), in one request for the list and one for the change: `--do` is `trash` (Gmail's Trash, which empties itself after 30 days), `untrash`, `archive`, `read`, `unread`, `spam`, `label` or `unlabel` (a label by its name, made on `label` when the account has none). It changes at most 500 messages a call and says how many more the search matches. Nothing is deleted for good. Its gate is `write`: it asks first only where the autonomy level makes every write ask (rule 73), and it never holds on outside content, since it acts on the person's own mailbox and sends nothing to anyone.

**`sylo mail filter`** makes a Gmail filter from at least one of `--from`, `--to`, `--subject`, `--query`, with `--do` one of `trash`, `archive` (skip the inbox), `read` or `label`. A filter never forwards. A connection that lacks Gmail's settings permission answers in plain words that no filter was made.

In the lab mode, the browser refusal for a connected app (`connectorFirst`) names these commands for Gmail and says that Sylo's rule held the work, not Gmail or the person's Chrome. The default mode and production are as they were: their skill pack is unchanged and only lab's email skill names the commands.

Rule 85, in the lab mode: a press is held in two cases only, a page that takes a card's number (toward `sylo browser pay`) and a press the judge reads as sending or giving access to someone the person's own words in this work did not ask for; this applies to whatever the work read, so a task that read the person's inbox holds a delete or an archive no more than one that did not. The default mode is unchanged.
