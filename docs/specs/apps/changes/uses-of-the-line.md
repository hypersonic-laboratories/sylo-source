# A call of a Hub tool app gets the uses its command was built with, and one that lists the AI at most is read from a Slack direct message

- **PR:** #6368
- **Rules:** 18, 19

Rule 18: a tool call is given a use only when both the manifest its command was made from and the manifest that runs list it. An app updated between the two gives that call
nothing its checks did not see; the next command line is built from the new manifest, whether or not the code changed with it.

Rule 19: what makes a tool a write is unchanged, and `kv`, `files` and `notify` still do not. A turn that came from a Slack direct message asks for more: it runs a tool only when
the app's `uses` list the AI at most, since saved items, files and a notice keep, delete or send something though none of it is the person's. A tool of any other Hub app, and every
tool in a Slack channel, is refused there.
