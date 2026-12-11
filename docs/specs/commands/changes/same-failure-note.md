# A command that fails the same way three times says so and asks for another approach

- **PR:** #2296
- **Rules:** none amended (no new rule number, action or flag, no wire change, no capability, no client protocol minor)

The `sylo` tool's result for a command whose line and error are the same as two earlier failures of the same run now ends with `That failed the same way 3 times. Change approach: another command, other flags, or ask.` The third failure and each one after it gets the line; the first two are as they were. "The same" is the command's canonical line and the first line of the error text (the part that says what failed: the manual the first failure of a command carries, and the hint the later ones carry, do not tell them apart), up to 300 characters. Only error results count; a success is never noted and forgets nothing. The note is words added to the end of an error's text: the command still runs as it did, the result's details and error mark are unchanged, and nothing is blocked. The count is per tool (per run or turn), in memory, at most 200 different failures remembered. Both a turn's and a task's `sylo` tool get it from the one place their result is made.
