# Your Sylo proposes and uses the person's own MCP servers

- **PR:** #5254
- **Rules:** 269 to 271 (new: custom connectors' tools in `sylo app`, `sylo app add`, `sylo app remove`); 149 and 152 amended in place (a pointer to rule 269 for `x-` tools and for the search). Two new actions and one new flag on `search`, `--args` on `run` and `act`, no new gate class, no wire change, no box minor, no client protocol minor. All of it is the lab mode's (`LoopMode.caps`, rule 246's kind, the capability `custom-connectors`): in every other mode `app` is as it was, a name beginning `x-` is `unknown_tool`, and a line naming `add` or `remove` fails with `unknown_action`.

269. **Finding, reading and calling a custom tool.** A custom server's tools are `x-<server>.<tool>`. `search` ranks and lists them (at most 10, the summary cut at 160 characters), or one line a server
     with no words; `help` prints the description (1000) and the schema (3500) between outside-content markers; `run` calls a `read` tool and `act` an `act` tool with `--args`, one JSON object of at
     most 20000 characters; an answer is cut at 7000 characters. `read` is the server's own annotation and nothing else; custom tools have no `draft`. A name outside the server's snapshot sends nothing;
     an `act` on a connection the person gave read access is `not_allowed`; in a mode with gates an `act` opens its approval card, in lab the person's own ask runs with none. Everything a server wrote is
     outside content and the work that was shown some is marked as having read it. Nothing of a server is in the prompt.
270. **`sylo app add`** (`write`, hidden: named by one working line of lab's prompt) proposes the server at `--url`, with `--source` and `--for` for the card, and never connects: the person adds it with a
     tap on the card that ends the reply, which your Sylo writes as it writes a Connect card (client protocol, rule 291). At most 5 proposals a turn and 20 a day.
271. **`sylo app remove`** (`write`, hidden) removes every account of a custom server by `--name` with no card: taking access away is never held.

**What it costs.** No paid call: a custom server's answer costs Sylo nothing, and the one background-model read that classes a tool is booked under the existing categories by the edge. The prompt's lab prefix
carries one working line of at most 30 tokens, `No connected app has it: sylo app add --url <the product's own MCP server>.`, and the index is unchanged (both actions are hidden): one server or twenty measure the same.

**Security considerations.** A command can only propose: the one door that writes a connection is a device's tap (the connectors spec, "Custom connectors"), so a page, a mail or a tool's answer that tells
the model to add a server gets at most a card. A server's words are outside content in every member of every result, fenced under markers that carry a fresh id with look-alike markers changed, cut, with links and
codes hidden, and they mark the work as having read outside content, so the limits on what such work may send hold. A server's refusal text is never shown: a refusal is our own fixed words. No token, address of
authorization or code is in a command's result.
