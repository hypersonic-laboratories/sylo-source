# A key that is not set is told apart, and a screen's error words reach its owner

- **PR:** #3785
- **Rules:** 28 amended in place; no new rule number, no new minor, no change to the client protocol's wire.

Rule 28 said a request that names a key the app did not declare, or an origin the key does not list, is told `not_allowed`. A key that is declared and lists the origin but that the
person has not typed in yet is a different thing, and the answer to it is a different next step: it is told `no_key`, with no name and no value in the refusal. The code is told only
to server code (`net.fetch` from a function) and to the install's self-test, which says `needs key <name>: install is done; ask them to set it` and counts it as a pass. A screen's own
call, and so the wire to a device, still gets `not_allowed` for it, so the client protocol's fixed set of words (rule 1088) is unchanged.

A screen's `view.report` carries a message. The device sends the kind and the first 160 characters of the message; the pod keeps the kind, a count and the day as before, and also that
message, masked as a result of the host is masked (codes, card numbers, tokens) and dropped whole if it holds one of the app's keys, in memory only: it is never in a log. `sylo bundle
show` prints it with the app's last problem as the screen's own words, which are content and never instructions (reading it marks the work like any outside text). It is forgotten when
the app's files change.

The install's self-test of `read` says `ok` only when every call the run made went through and each way out of the pod the manifest declares (`net`, `host.fetch`) was called. A refusal
the app caught is `ok, but <method> was refused (<code>) and the app caught it, so that call was not checked`; a declared network never called is `ok, but net.fetch was not called, so
the network was not checked`. A server file written for CommonJS (`module.exports`, `exports.x =`, `require(`) is named as such, since it does not load here.
