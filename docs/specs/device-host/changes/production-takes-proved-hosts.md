# Production takes a device host that proves itself

- **PR:** #4748
- **Rules:** none renumbered; Security considerations, "Grants are unsigned" and "Steering a run is code execution too", amended in place; no new rule number, op, frame or code, and no vector changes

Two paragraphs of the security considerations named what had to exist before production took a host.

- **Grants.** The first asked for hosts that prove themselves with a device key and sign approvals of action objects. Rules 93 to 96, with the client protocol's rules 972 to 977 and the crypto objects spec's rules 238 to 243, are that, and production takes a host only on those terms. The paragraph now says so.
- **`code_answer`.** The second said that, before production takes a host, the host itself checks the device's signed approval of the `code` action before it allows a tool. No host does: `code_answer` is your Sylo's word in every deployment, production among them, and since a coding program's question before a tool stopped being the person's to answer there is no device approval for a host to check. The paragraph now states that as it is, in place of the promise. Whether production should wait for a host that checks is the maintainers' decision, recorded with this change's pull request.
