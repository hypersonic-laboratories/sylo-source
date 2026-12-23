# A dev account's first line statement in the module's test build

- **PR:** (this PR)
- **Rules:** none amended; rule 357 ("The first statement": on a chain with no trusted signer the identity key signs it) now has a second
  place that runs it, the WebAssembly module's test build; no new rule number, object, tag, error code or vector
- **Deep-gated:** yes

The two calls that make a line statement, `line.first_members` and `line.sign`, were a native instance's alone: the WebAssembly module
left them out in both its builds. They are now in the module's test build too (`sylo_crypto_vectors.wasm`, the `vectors` feature), the
same core code a native instance runs. A dev account, whose chain has no trusted signer (rule 343), can then sign its first statement
with its identity key where a tool stands in for a phone, as the terminal client's People harness does on staging and locally.

The release module is unchanged, byte for byte: it still leaves out both calls, and every other call that makes a line, a card or a
rotation (`line.act_finish`, `line.act_words`, `device.sign_head_on_line`, `device.sign_change_head_on_line`, `dev.peer_card`,
`device.peer_card`, the rotation's calls). The test build keeps leaving out all of those but the two. The test build never reaches
production twice over: the package refuses to make an instance of it for `production` (`SyloCrypto.instantiate`), and a production
verifier refuses a chain listing a dev device (rule 63), so a line a dev account signs this way is never one production takes.
