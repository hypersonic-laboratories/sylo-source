# A missing Chrome parks only an errand they asked to run in their Chrome

- **PR:** #2588
- **Rules:** 140 (amended in place; no new rule number, action, flag or code; no wire change and no client protocol minor)

In a turn that was refused for their Chrome (rule 140, change 1.270), a `sylo task start` that names Sylo's own browser (`--browser` or `--open` with
`--in cloud`) is no longer refused: it is the model's own reading that the person never tied the errand to their Chrome. A start that names no browser
(`--browser` or `--open` alone) is still refused `not_allowed`, and a start for their Chrome is still refused by the host's answer. The one rule for a Chrome
that is not connected is said in the same words by that refusal's hint, the `not_connected` hint of the host and the words a task is given when its Chrome
goes mid-task: where they asked for their own Chrome, or the work pays or uses a card from their Vault, the model tells them and asks and ends its reply;
where they named no browser it goes on with `--in cloud` and says so in one short line. The message of the `not_allowed` refusal is now `Their Chrome can't
take this now, so a start that names no browser does not go to Sylo's own: name --in cloud for that.`, and the `not_connected` hint's parenthesis reads `(last connected about <n> seconds ago)`; the hold of a task already working in their Chrome
(its `--in cloud` refused until their own message) is unchanged, with its own words.
