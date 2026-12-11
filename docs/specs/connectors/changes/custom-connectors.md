# Custom connectors: any MCP server by its address

- **PR:** #5254
- **Rules:** 118 to 131 (new); 117 amended in place

A person's Sylo connects any remote MCP server by its https address, reads its tools and calls them (rules 118 to 131, in the section "Custom connectors"). A
connector's definition becomes data in two new sealed records of scope `connectors`: `custom`, one per connected account (rule 119), and `custom_tools`, one tool
snapshot per server (rule 120). One function, `customOrigin`, accepts every address (rule 118); a probe reads the server's protected-resource and
authorization-server documents, each address checked first, and ends with nothing kept on a hostile one (rule 121); a client comes from the environment's client
metadata document or dynamic registration of a public client (rule 122); and the device opens the consent URL only at the origin its card showed, with our callback once and
`S256` (rule 123, operation `check_custom_consent`). The token goes only to the endpoint's origin and no server failure text is ever returned (rule 124); the client declares no
capability (rule 125); tools are a capped snapshot (rule 126) classed by the server's `readOnlyHint` and never by a description (rule 127); a connector is added only by a
device's tap (rule 128). Rule 117's last sentence is amended in place: a custom connector's tools are its own snapshot. New operations `check_custom_origin`, `check_custom_consent`,
`decode_custom` and `decode_custom_tools`, with vectors; new codes `invalid_origin`, `not_mcp`, `registration_unavailable` and `not_available`. Nothing here changes the version number: no
peer reads a connectors version, and the wire (the client protocol's capability `custom_connectors`) is its own change.
