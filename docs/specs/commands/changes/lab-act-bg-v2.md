# `sylo remote start` takes the spellings a model writes, and a start on the cloud computer says so

- **PR:** #5010
- **Rules:** none new (a change to what `sylo remote start` accepts; no wire change, no client protocol minor or capability; deep-gated)

`--folder` takes `/Users/<name>/<rest>` and `/home/<name>/<rest>` as `~/<rest>`; the computer's own folder check is still the boundary, and a bare home folder is still refused. `--mode` is read without regard to case or separators: `acceptEdits`, `accept_edits` and `accept edits` are `accept-edits`, and `ask` is `default`. A mode that asks nothing (`bypassPermissions`, `full`, `full-access`, `auto`) is refused with `invalid_flag_value`, naming the two values; no command starts such a session (rule 844 is unchanged). `--model` takes any value beginning with `opus`, `sonnet` or `haiku` (any case, any suffix) as that family. The command's description no longer names "full access".

A start the cloud computer refuses is answered `not_allowed` with `detail: "box"` (it was `"mode"`), and the command says: "Claude Code sessions don't start on the cloud computer; they start on one of their own computers." with the hint to run `sylo remote list`. Every other refusal for a mode keeps its words.
