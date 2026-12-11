# Browser act takes its steps as one JSON array

- **PR:** #2321
- **Rules:** 83 (the `act` action's flags, amended in place); no new rule number, no wire change, no client protocol minor, no capability name (nothing new is said between a device and the cloud)

`sylo browser act` takes `--steps`, one string holding a JSON array of 1 to 8 steps, each `{"verb", "ref", "text"}`, so a model writes a step the way it writes any tool argument and not
in a mini-grammar of its own. The bench runs refused 5 of 6 acts as `invalid_flag_value`, each followed by single commands, because a one-line step was written in a way the grammar
did not read.

**A step** names its verb and what that verb takes: `click` (`ref`); `type` (`ref`, `text`; `"clear": true` empties the field first); `select` (`ref`, `text` is the option); `press`
(`text` is the key, `ref` optional); `wait` (`text` is seconds, 1 to 30, or words to wait for, and may be left out); `scroll` (`text` is `up` or `down`, or `ref` alone, exactly one).
Any other key, a part a verb does not take, a part it needs that is missing, or a ref that is not `e` and a number refuses the act. `open`, `back`, `tabs`, `look`, `observe`, `drag`,
`fill`, `pay`, `upload` and `keep` are never steps, as before, with the same hint naming the single command. A step is read as the one-line step it spells, so both forms have one reading,
one 300-character limit and one set of box limits.

**One step is an act.** The count is 1 to 8 (it was 2 to 8). A lone step object stands for an array of one.

**The old form is still read.** `--step "<verb> [<ref>] [<rest>]"`, up to 8 times, works as before, and a string in the `--steps` array is read as one. `--steps` and `--step` together are
refused; so is neither.

**A refusal names the failing step and the shape it expects.** `Step <k> is not one that sylo browser act takes, so no step was done.`, and the hint gives that verb's shape, such as
`A type step is {"verb":"type","ref":"e14","text":"Lisbon"}`, or the list of steps when the verb is not one. Text that is not JSON, no step, nine steps, or both forms is refused whole with its
own message and the shape. Nothing runs before every step has passed, and no word of a step's value is in any refusal.

The steps still go through the one function a single command goes through, with the gates of rules 85, 86, 88, 105 to 107 and the egress check on every string of the call, as in
`browser-act.md`.
