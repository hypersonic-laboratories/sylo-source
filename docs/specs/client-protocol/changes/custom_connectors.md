# Custom connectors: a device adds an MCP server by its address and a tap

- **PR:** #5254
- **Rules:** 1148 to 1155 added; capability `custom_connectors` (`CAPS`), no new minor
- **Deep-gated:** yes

A person connects an MCP server that is not in the build's table. The device sends `custom_probe` (`probeId`, `url`); your Sylo checks the address,
probes the server and answers `custom_proposed`: a proposal (title, endpoint host, the host the person would sign in at, tool count and first names, who
proposed it, an expiry) or a failure with one code. The person's tap sends `custom_connect` (`connectId`, `return`, and one of `proposalId` or `server`)
after a sub-intent naming `connectors`; for an OAuth server your Sylo answers `custom_consent` (`connectId`, `url`, `expires`), which the device opens only
after `check_custom_consent`. The flow ends in `account_result`, whose failure codes gain `not_mcp`, `registration_unavailable` and `not_available`.

Only `custom_connect` makes a connector, so a page, a mail, the model or a server can cause a proposal and nothing more. The two server frames are types a
connection that did not say the capability does not define; the two client frames are refused it with `unknown_frame`, and a browser's companion with
`device_required`. A deployment that does not honour loop modes answers `not_available`, so production has no custom connector by code.

A new connection is written at level `act` (read and act); the `account_result` `connected` carries it, and the person may lower it afterwards.
