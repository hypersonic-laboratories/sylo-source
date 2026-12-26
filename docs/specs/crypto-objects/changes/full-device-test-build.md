# What only a full device does, in the module's test build

- **PR:** (this PR)
- **Rules:** none amended; no new rule number, object, tag, error code or vector
- **Deep-gated:** yes

The calls only a full device makes (a rotation, a line's statements and the heads held back for them, a card, a contact card's box, a talk
record and its card, what talk keys sign, seal and open, and a chat's alert opened on a phone) are a native instance's alone. The WebAssembly module's release build leaves them
out, and so did its test build but for the two calls of `line-statement-test-build.md`. So the app's own tests of a phone's part had to answer
these calls with stand-ins, and a test that stops a lock-out at each step and starts it again tested the stand-in's memory, not the core's.

The test build (`sylo_crypto_vectors.wasm`, the `vectors` feature) now has all of them, the same core code a native instance runs. It replaces the
sentence in `line-statement-test-build.md` that says the test build keeps leaving out all of those but the two.

The release module is unchanged, byte for byte: a local build of it with this change and one without are the same bytes, on each base it was
built on. The test build isn't among the package's exports, the package makes an instance of it only when the caller passes
`allowTestInputs: true`, and never one for `production`.
