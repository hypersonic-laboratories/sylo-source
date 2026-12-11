# In the lab, `sylo note add` names the live note a changed fact looks like it replaces

- **PR:** #3350
- **Rules:** the rule that gives `sylo note add` `--replaces` (amended in place; no new rule number, no wire change, no client protocol minor or capability; a hidden, lab-only flag `--both`)

In a mode that keeps its work (the lab), `sylo note add` with one `--text` and no `--replaces` first looks for a live note the new words may be a changed value of: one that names a
subject the new note names, sits under the same topic (or both under none) and shares a word of four letters or more that is no subject's name, else the newest live note within
the restated-fact cosine band in meaning (0.7, `RECENCY_NEAR`). A note the person may not read, an archived one and one that says the same words are never named. When one is found nothing is kept and
the result is `Nothing saved yet: this looks like it replaces #<id> ("<first 70 characters>", <day> <month>). If it does, <how>. If both stand, run the same command again with --both.`, where
`<how>` is `run the same command again with --replaces <id>` for a note your Sylo kept, and `sylo note edit --id <id> --check <check> --text "<new words>"` for one the person wrote (`--replaces`
refuses it). `--both` (hidden, a boolean) keeps the new note beside the named one. A search that fails names nothing, and the note is kept as it always was. With several `--text` the check is not made.
Outside the lab `--both` is `unknown_flag` and `sylo note add` is as it was: no lookup is made and its output does not change. The result is command output only: the prompt prefix is unchanged.
