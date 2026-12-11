# The app reads the Hub through its Sylo

- **PR:** #4396
- **Rules:** 1110 (new, claimed in #498; no client protocol minor)

Capability `hub_live`. The person's Sylo reads the live Hub (hub spec, rule 7) and a device that speaks `hub_live` reads the Hub through it; a device that does not keeps reading its seed.

1110. **The Hub through the Sylo** (from change `hub_live`; capability `hub_live`). On a connection that speaks `hub_live`:
     - `hub.get {seq}` asks for the Hub's head and index; `seq` is the (generation, `seq`) the device holds, or absent. The Sylo answers `hub.state {head, index}` with the head and the index it has accepted (base64url head, the index as its text, hub spec rules 3 and 9), or `hub.unchanged` when the pair is no higher than the device's.
     - `hub.blob {hash}` asks for one body, picture or pod zip by its hash; the Sylo answers with its bytes (base64url) once they match the hash, or `hub.missing`.
     - The device verifies the head with its own pinned keys and its own floor, as it verifies its seed (hub spec, rules 5, 6 and 19), and draws the Hub from the index it checks; it never trusts the Sylo's own check. A head or a blob that does not verify is dropped and the device keeps what it holds. A device never holds a pair lower than the one it holds.
     - A Sylo sends an entry of `community/` (hub spec, rule 10: `author`, `review`, `report`) only to a connection that speaks `hub_live`; others are sent the seed's entries only. An index over the frame size limit is sent in parts, which the device joins before it checks the hash.
     - The `report` address opens through the allowlisted open-out to the public source repository.

A connection that did not say `hub_live` in its `hello` is sent none of these frames and sends none: `CAP_LOWERINGS` drops them and `CAP_CLIENT_CHECKS` refuses them from it.

Frames (the edge side; the app's reading is a later slice). `hub_get` carries the sequence number the device holds (`seq`, optional); the answer is `hub_state`: the signed head (`head`, base64url, at most 2048 bytes) with the hash of the index it names (`index`), or `unchanged: true` for the head the device holds, or `unavailable: true` when the Sylo reads no Hub now. The device then fetches the index and each file the head names with `hub_blob` (`hash`), answered by `hub_data` in parts of 65536 bytes (`part`, `parts`, `last` on the final one) or `missing: true`. A Sylo answers `hub_blob` only for a hash the head it reads names, and reads the live signed head when it holds one and the seed its build carries otherwise.
