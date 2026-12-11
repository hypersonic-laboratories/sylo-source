# A connector's name in the connectors frame

- **PR:** #5897
- **Rules:** 783 and 784 (amended in place; no new rule number, no client protocol minor)

Capability `connector_names`. To a connection that says it, each connector of the `connectors` frame carries `name`, what the server's table calls it: one line of at most
64 characters. A device whose own build lacks a connector (one added in a later build, connected from a newer device) lists that connector's connections by this name, as plain
text, and by the connector's id where none came. The name is display text: it picks no behaviour, and an approval card never shows it (rule 94). A connection that did not say
`connector_names` is sent the frame without it.
