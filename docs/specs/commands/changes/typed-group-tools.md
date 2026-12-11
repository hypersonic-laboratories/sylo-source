# Typed group tools

- **PR:** #2261
- **Rules:** a new rule, numbered one above the highest rule on main when this merges (239 today, so 240); no new action or flag, no wire change, no client protocol minor, no capability name (the tools are between the loop and the model)

240. **Typed group tools.** In a loop mode that sets `tools: "typed"` (only `lab-typed`, which is not a default anywhere), the model also sees one tool for each group
of the built-in namespaces that has two actions or more in its command line (`chat`, `task`, `web`, `browser`, `computer`, `files`, `memory`, `mail`, `app`, `mac` and
`vault`; `packages/cli/src/typed-tools.ts`), beside the `sylo` tool, which is then described as the tool for any other command line, a connected app's included. A typed
tool's arguments are `action`, which is `<namespace> <action>`, and the flags of the actions of its group, each once; a person's Hub apps are in no typed tool, so none of
their words reaches a tool schema. **A typed call is only another way to write one command line.** `lineOfCall` (`packages/cli/src/tool.ts`) is the one map from a
call's arguments to the line, a function of the arguments alone and never of the tool's name: `{ "action": "note add", "text": "x" }` is `sylo note add --text=x`, each
flag one word, a switch as `--name` (true) or nothing (false), a list as one word for each item, a number in decimal; arguments with a `command` and no `action` are that
line as written. A property the action does not have is written too, so the command line answers `unknown_flag` as it does for a line typed out. The written line is read
back into words and compared with what was given; a value that cannot be written as one word (an object, `null`, a fraction, a NUL, a lone surrogate, a line past the
length a command line may have) is refused with `invalid_flag_value`, a property that is no flag name with `unknown_flag`, and an `action` that is not two names with
`invalid_syntax`, each naming the flag and never a value (rule 30). The line then runs through the `sylo` tool, so the ledger, the call hold, the steps, the manuals
rule, the bar on provoked work and on repeated acts, the autonomy gate and the egress check see the line they see for one the model typed; a refusal before that is
reported as `refused` with its code. Everything that reads a call's command from its arguments (the privacy floors for the Vault and Personal Info, the outside marks,
the ledger of what a run did, the check of a reply's claims) reads `commandOfCall`, the same line.
