// The modules' budgets: what the release module adds to every Worker that bundles it, what the key page's module adds to the key page, and what
// each instance costs in memory. Raising a number here is a reviewed change, with the reason in the commit.

import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { SyloCrypto } from "../../ts/index.ts";
import { loadKeyPageModule, loadModule } from "../../ts/node.ts";

const KIB = 1024;
// The sealed view and the signed fill key each raised this to 920 and 332 on their own; together the module is 934 KiB and 334 KiB gzipped.
// A routine's allowances and what they cover take it to 946 KiB and 341 KiB; a connection's pre-approval to 953 KiB and 341 KiB. crypto-bigint 0.7.6's constant-time fixes (RUSTSEC-2026-0387) add about 1 KiB: 957 KiB and 345 KiB gzipped.
// Workers count the compressed size of a script and its modules against their limit; the raw size is what each isolate compiles.
// The Hub's reader (the hub spec's verify_head, check_index and check_entry) adds about 30 KiB and 13 KiB gzipped (hidden-text and address checks
// included), on top of crypto-bigint 0.7.6: 988 KiB and 358 KiB gzipped. The tables of the unassigned and private-use code points (the hub spec's
// hidden marks, rule 9; core/src/unassigned.rs, generated) add 5 KiB: 993 KiB and 360 KiB gzipped.
// Showing a seed's code on the person's screen (rule 229) adds about 2.5 KiB: 996 KiB and 363 KiB.
// The box's backups (rules 231 to 236: the sealer, the re-wrap and the streaming opener) add 19.8 KiB and 6.8 KiB gzipped: 1016.2 KiB and 368.4 KiB.
// A host's proof and the approvals signed on the device that acts (rules 238 to 243: the host proof's decoding and check, `!host-op` and
// `!acting`, and the host's approval check) add 5.3 KiB and 2.3 KiB gzipped, on a main of 1016.4 KiB and 364.6 KiB: 1021.6 KiB and 366.9 KiB.
// A device's marker (crypto objects 1.25: `soft` and `dev` on a platform device, in its entry, its vault and its pairing offer) takes it to
// 1023.7 KiB and 371.9 KiB gzipped.
// The offer's `lasting` member (crypto objects 1.29, rules 109 and 264: its coding, the joiner's check and the approver's choice) adds about 1.3 KiB: 1025.2 KiB.
// Passkey signatures (crypto objects 1.27, rules 247 to 249: the passkey-signed form's decoding and `verify_passkey`) add about 2.7 KiB: 1027.9 KiB
// and 369.3 KiB gzipped.
// Web entries in the chain (crypto objects 1.27, rules 246, 250, 251, 253 and 257: their decoding, `until` and expiry, the rotation, what a web
// device's keys sign, `wrong_device`, and the passkey check under a chain) add about 10.7 KiB and 8.1 KiB gzipped: 1038.6 KiB and 377.4 KiB.
// Your Sylo on a computer (crypto objects 1.30, rules 265 to 284: the home fact and its check in the chain, tickets, tunnel and channel
// proofs, the Noise channel, moves, a home's receipts and releases, package parts and manifests, and their calls) add about 70.5 KiB and
// 23.3 KiB gzipped: 1109.1 KiB and 400.7 KiB.
// A web device's secrets at rest (crypto objects 1.27, rule 252: the PRF salts, the key from the PRF output, its seal and open, and their calls)
// add about 5.2 KiB and 1.7 KiB gzipped: 1114.4 KiB and 402.4 KiB.
// The relay's keyless check of a package's manifest (rule 283's steps 1 to 6) adds about 2.5 KiB and 0.8 KiB gzipped: 1116.9 KiB and 403.2 KiB.
// The offer's `background` member and the check of a hands grant's signing key (crypto objects 1.35, rules 109, 112 and 250: its coding, the joiner's
// check, the approver's choice, and a web entry's keys refused) cost about 0.3 KiB, paid back by leaving the non-lasting hands offer out of the build
// (only the core's tests make one): 1116.8 KiB.
// A browser's channel proof (crypto objects 1.33, rule 285: its prepare and finish) and the web grant's head in a transfer add about 2.3 KiB
// and 0.6 KiB gzipped, on a main that holds the keeper's checks: 1119.2 KiB and 404.1 KiB. Both together, the one check of a grant's head
// serving a web grant and a hands grant: 1119.0 KiB.
// A package's files (crypto objects 1.36, rule 286: the file list's making, reading and checks, the manifest's `files`, and their calls) add
// about 10.6 KiB and 3.4 KiB gzipped: 1129.8 KiB and 407.5 KiB.
// A web login's view offer (crypto objects 1.40, rules 207 and 287: the grant member, the ten checks of a grant, the offer's prepare and finish, and
// their calls) adds about 7.7 KiB raw and 2.5 KiB gzipped, all of it code the extension needs to hold a web login to its grant: 1137.4 KiB.
// A package opened part by part (crypto objects 1.43, rule 288: the opening's state, a part's own header read as it streams in, the pieces'
// checks, their calls and the one-call open taken out) adds about 4.9 KiB raw and 1.1 KiB gzipped: 1142.3 KiB and 411.5 KiB.
// A Sylo brought back to the cloud (crypto objects 1.44, rule 283 step 6 and rule 267: the change head that drops the home beside the removal of
// its device, and the manifest expectation `back`) adds about 0.6 KiB raw and 0.3 KiB gzipped, on a main of 1142.4 KiB and 408.3 KiB: 1143.0 KiB
// and 408.6 KiB, ten bytes past the old line.
// A manifest signed from its parts' sums (`signManifest` taking each part's `{ size, hash }`, so an export sends its parts one at a time and
// keeps no part's bytes) adds 464 bytes raw and 228 gzipped, on a main of 1170442 bytes and 421843 gzipped by this test (45 bytes under the
// old line): 1143.5 KiB and 412.2 KiB.
// A mailbox item's check against the one-turn intent that names it (crypto objects 1.47, rule 289: `!item` read and checked at decoding, the
// check itself, its operation and the binding a device signs) takes the module to 1174927 bytes and 423518 gzipped by this test: 1147.4 KiB and
// 413.6 KiB, about 4.4 KiB raw and 1.4 KiB gzipped over the last line's figures.
// The epochs a take-in turns (crypto objects 1.48, rules 290 to 292: the turn in the take-in head, `links` read and checked at decoding and
// kept by the chain, the keyring's walk from a newer secret back through them, and the links' call) take it from 1174927 bytes and 423518
// gzipped on its main to 1186210 and 428614 by this test: 1158.4 KiB and 418.6 KiB, about 11 KiB raw and 5 KiB gzipped.
// The sign-in with another company's account (crypto objects 1.53, rules 293 and 294: the `sso` action's members and the approval's check) takes it
// from 1159 KiB raw to 1165.1 KiB by this test, about 6 KiB; compressed it is 420.4 KiB, up from about 418.8 KiB.
// RoboForm's export reader (crypto objects 1.54 and 1.56, rules 191 and 192: the repeating column's fields skipped as the file is read, one
// password taken from them, and the rows capped as they are read) takes it from 1193720 bytes on its main to 1195431 raw by a build with the
// remapped paths, and to 431768 gzipped by this test: 1167.4 KiB and 421.6 KiB, 1.7 KiB raw and about 1.2 KiB gzipped over the last line, which
// the two lines are raised by 2 KiB and 1 KiB for.
// Every field of an import row accounted for (crypto objects 1.57, rules 191 to 193: key columns by name, the form fields placed, kept as keys or
// counted, and the new count) takes it from 1194158 bytes on its main to 1200098 raw by a build with the remapped paths, and from 430714 to
// 433206 gzipped by this test: 1172.0 KiB and 423.1 KiB, 5.8 KiB raw and 2.4 KiB gzipped over the last line, which the two lines are raised
// by 6 KiB and 2 KiB for.
// What a row carries kept by value (crypto objects 1.57, rules 191 to 194: a key's name read by its words, a row compared with the login it
// is for by password, note and title, a second password kept as a login of its own, the held logins opened to compare, and the count) takes
// it from 1200098 bytes raw to 1208988 by a build with the remapped paths, and from 433206 to 436682 gzipped by this test: 1180.7 KiB and
// 426.4 KiB, 8.7 KiB raw and 3.4 KiB gzipped over the last line, which the two lines are raised by 8 KiB and 3 KiB for.
// Every row of an import counted once (crypto objects 1.58: the counts `merged` and `rows`) adds a few hundred bytes; the two lines are raised by 1 KiB
// each, so the next change to the reader does not have to be the one to find the line.
// A vault of any size held for an import a few logins at a time (crypto objects 1.59, rule 194: `import_hold`, the instance's stage of opened
// logins behind a handle, and the count `repeated`) takes it from 1209517 bytes on its main to 1217163 raw by a build with the remapped paths, and
// from 437251 to 439880 gzipped by this test: 1188.7 KiB and 429.6 KiB, 7.5 KiB raw and 2.6 KiB gzipped over the last line; the two lines are raised by 8 KiB and 2 KiB.
// One facility for every many-record operation's held records (crypto objects 1.60, rule 194: the generic held set, `handoff.hold` and the
// staged `handoff.verify`, and the import's hold on top of it) takes it from 1217163 bytes raw to 1223561 by a fleet build without the remapped
// paths (CI's remapped build is a little smaller), and from 439880 to 440800 gzipped by this test in CI: 1194.9 KiB and 430.5 KiB, about 6 KiB raw
// and 0.9 KiB gzipped over the last line; the raw line is raised by 7 KiB and the gzip line by 4 KiB (gzipped 497948 by this test, 2.0 KiB over its main).
// The web device's two new statements (crypto objects, rules 246 to 259: the scope wrap sealed and opened, and the retire cancel with its own
// key role) take it from 1226752 bytes on its main to 1231409 raw by a fleet build without the remapped paths, and from 440800 to 443185
// gzipped by this test: 1202.6 KiB and 432.8 KiB, 4.6 KiB raw and 0.8 KiB gzipped over the last line, which the two lines are raised by 6 KiB
// and 2 KiB for.
// A web device's unlock statement and resume proof (crypto objects rules 295 and 296: the two objects' members and checks, the statement's
// verification against the chain with the passkey's assertion, the four prepare and finish operations and the verify operation) takes it
// from 1223561 bytes raw on its main to 1235451 by a build with the remapped paths, and to 444324 gzipped by this test: 1206.5 KiB and
// 433.9 KiB, about 11.6 KiB raw over the last line's figure; the raw line is raised by 12 KiB and the gzip line by 4 KiB.
// Both together (the scope wraps and retire on main, then the unlock statement and resume proof merged on top) measure 1241966 bytes raw
// and 443171 gzipped by a local build with the remapped paths; adding each change's CI-measured growth gives about 1213 KiB and 436.2 KiB.
// The raw line is 1216 KiB and the gzip line 438 KiB.
// A browser joining as a vault-only device (crypto objects rules 110, 111, 253 and 254: the offer's web join checked against the chain's key page,
// the transfer of scope secrets in place of the ARK, `WebDevice`, and the joiner's and approver's ops) adds 32174 bytes raw. Merged with the unlock
// statement above, a fleet build without the remapped paths (CI's remapped build is a little smaller) measures 1273976 bytes raw and 459038 gzipped
// by this test (Node 26): 1244.1 KiB and 448.3 KiB; the two lines are 1246 KiB and 450 KiB.
// The head that drops a lapsed or retired web entry (crypto objects rules 251 and 257: `Root::lapsed_head`, its op and the binding) adds 3735 bytes raw:
// 1273976 to 1277711 by the same fleet build, 1247.8 KiB, 1.8 KiB over the last line, which is raised by 4 KiB; gzipped it stays within its line.
// A web device's own operations (crypto objects rules 47, 51, 252, 256 and 258: its secrets sealed for the key page's storage and opened again, the
// scope wrap opened, a vault record's labels and fills made from the record, and the request and connection proofs prepared and finished) take it
// from 1277942 bytes raw on its main to 1300877 by a fleet build without the remapped paths (CI's remapped build is a little smaller), and from 456799
// to 463088 gzipped: 1270.4 KiB and 452.3 KiB, 22.4 KiB raw and 6.1 KiB gzipped over the last line; the raw line is raised by 25 KiB and the gzip line by 6 KiB.
// The background key alone (crypto objects rule 297) leaves its two calls out of the module, as no Worker or page holds a platform's background
// key; the prepare and finish it shares with the platform device take it from 1301721 bytes and 466810 gzipped on its main to 1301790 and
// 466840 by a build with the remapped paths: 1271.3 KiB and 455.9 KiB, within both lines. With the calls in, it was 467563 gzipped in CI.
// A package's file list made from pages and read in pieces (crypto objects 1.66, rule 298: the reader that decodes element by element with the whole
// reader's codes, the maker that sorts pages, the opening's check of a list read so, and their calls, which the whole-list calls now go through) takes
// it from 1301790 bytes raw on its main to 1309875 by a local build with the remapped paths, and from 466840 to 469116 gzipped by this test: 1279.2 KiB
// and 458.1 KiB, 7.9 KiB raw and 2.2 KiB gzipped over its main; the raw line is raised by 8 KiB and the gzip line by 3 KiB.
// A login's pod copy (crypto objects 1.68, rules 299 to 301: the `pod-login` object's check, the copy's making and sealing, the fill made from it with
// the keyring's call, and their bindings) and the domain default take it from 1309875 bytes raw on its main to 1329796 by a local build: 1298.6 KiB,
// 19.5 KiB raw over its main, and from 469116 to 475053 gzipped by this test (5.8 KiB); the raw line is raised by 17 KiB and the gzip line by 6 KiB.
// An app's seal (crypto objects 1.69, rule 302: the header's reader and checks, the payload key, the two calls and their bindings) takes it from
// 1329796 bytes raw on its main to 1334734 by a local build with the remapped paths (1303.4 KiB, 4.8 KiB over its main), and from 475053 to 476979
// gzipped by this test (1.9 KiB); the raw line is raised by 5 KiB and the gzip line by 4 KiB (gzipped 497948 by this test, 2.0 KiB over its main).
// The Locked folder (crypto objects 1.71, rules 303 to 307: the lock's key pair and vault item kind, an item key's wrap and release, the locked item's seal,
// the two statements and their checks, the password wrap with Argon2id, and their bindings) takes it from 1334734 bytes raw on its main to 1394680 by a
// local build with the remapped paths (1362.0 KiB, 58.5 KiB over its main; the measured cause is Argon2id, with the Blake2b it runs on, which the password hash pulls in), and from 476979 to 493022
// gzipped by this test (15.7 KiB); the raw line is raised by 60 KiB and the gzip line by 17 KiB.
// The Locked folder's password at the key-release Worker (crypto objects rules 305 and 307, key release rules 73 to 75: the `lock-pw` statement and its check, the
// request and the answer, the Worker's lock and password keys with the HMAC, and their bindings) takes it from 1394680 bytes raw on its main to 1410599 by a local
// build (1377.5 KiB, 15.5 KiB over its main), and from 493022 to 494184 gzipped by this test (1.1 KiB); the raw line is raised by 16 KiB and the gzip line by 4 KiB (gzipped 497948 by this test, 2.0 KiB over its main).
// A web device opens a lock item (crypto objects change web-lock-item: `WebDevice::open_lock_item` and its binding) takes the same local build from the branch's
// 1414144-byte line to 1417408 bytes raw (1384.2 KiB); the raw line is raised by 4 KiB.
// The Remote grant (the signed yes or no a computer checks: its decoding, check and signing, and their calls) takes the release build from the branch's
// 1417408-byte line to 1425658 bytes raw (1392.2 KiB, 8.1 KiB over); gzipped it is 502584 by this test. The raw line is raised by 9 KiB and the gzip line by 4 KiB.
// The shared sessions' routing (#4038) and the sign-in host check (#4026) took the CI release build to 1427468 bytes, 12 over the line; the raw line is raised by 2 KiB.
// With the work on dev since, the CI release build gzips to 504182 bytes by this test, 374 over the gzip line; the gzip line is raised by 2 KiB.
// A phone's notice keys for its notification extension (core `notice_keys`) stay out of the module, as only the iPhone's native instance seals
// them: with the call in, the CI release build was 1431850 bytes, 2346 over the line; without it a local build is 40 bytes over its main.
// An invite's keys and join proof (people spec 1.0, rules 25 to 29: the HKDF and HMAC derivations, the constant-time check and their three calls) take a
// local release build with the remapped paths from 1428259 bytes raw without the calls to 1432732 with them (4.4 KiB), and from 500086 to 501809 gzipped
// by this test (1.7 KiB); the raw line is raised by 5 KiB and the gzip line by 2 KiB, since CI's gzip was 1.6 KiB under its line before them.
// Rotating the root key (crypto objects change `rotate`, rules 330 to 343: the head's `recovery`, `signers`, `trust` and `!rotate` and their decoding, the head
// digest, the trust and rotate statements and their checks, the protected acts and a plain head's epoch caps, the rotation head's checks, the trusted set and
// the rotation epochs a chain keeps, a reset's cancel by a trusted signer, and the calls `chain.state`, `chain.replace_fork` and `bundle.head_digest`) takes a
// local release build with the remapped paths from 1432636 bytes raw on its main to 1456743 (1422.6 KiB, 23.5 KiB over its main), and from 501816 to 511674
// gzipped by this test (9.6 KiB). The calls that make a rotation or a words statement stay out of the module, as only a full device's native instance makes
// them: with them in, it was 1478688 bytes and 519505 gzipped. The raw line is raised by 24 KiB and the gzip line by 10 KiB.
// Peers (crypto objects change `peers`, rules 344 to 358) take a local release build with the remapped paths from 1456743 bytes raw on its base to 1506964
// (1471.6 KiB, 49.0 KiB over), and from 511674 to 534066 gzipped by this test (521.5 KiB, 21.9 KiB over). Measured apart, by leaving each out of the module in turn: the four
// object types and their decoding, what a chain keeps of its line after each head, the two new types `device.prepare` signs and the eight codes, 10.7 KiB;
// the four checks with no key that the backend and a person's Sylo make (`peer_card.verify`, `peer_line.verify`, `contact_pin.verify`, `person.verify`, with
// `chain.line_state`), 25 KiB; the item a Sylo signs, seals and opens with its keyring (`activation.seal_peer_item`, `activation.open_peer_item`), 13 KiB.
// Each is one the backend or your Sylo's object runs, so none can leave the module. What only a full device makes stays out, as a rotation does: a card, the
// first statement's members, a statement the words or the identity key sign, a head held back for its statement, and a rotation's handoff. With the calls that
// make a card, a statement and a held head in, it was 13.3 KiB larger raw and 4.7 KiB gzipped. The raw line is raised by 48 KiB and the
// gzip line by 19 KiB.
// The head's own signer on each line point and its check in `peer_line.verify` (rule 358, step 3) take a local release build with the remapped paths
// from 1506964 bytes raw to 1507480 (1472.1 KiB, 0.5 KiB over), and from 534066 to 534236 gzipped by this test (521.7 KiB). That left 0.9 KiB under the
// raw line, less than a CI build has landed over a local one: the raw line is raised by 2 KiB. The gzip line stays.
// A signed peer item checked with no key (crypto objects rule 359: `check_peer_item` and its call `peer_item.check`, which the backend runs on a
// report's evidence, so it can't leave the module) takes a local release build with the remapped paths from 1507492 bytes raw without the call to
// 1510258 with it (1474.9 KiB, 2.7 KiB over), and from 534165 to 534882 gzipped by this test (522.3 KiB, 0.7 KiB over). That left 142 bytes under
// the raw line, less than a CI build has landed over a local one: the raw line is raised by 3 KiB. The gzip line stays.
// A login your Sylo makes and a device adopts (crypto objects change `pod-made-logins`, rules 360 to 362: the password's draw, the made copy and its fill, the
// adoption's checks and Vault record, and their two calls) take a local release build with the remapped paths from 1510258 bytes raw on its main to 1522180
// (1486.5 KiB, 11.6 KiB over), and from 534882 gzipped to 541113 by this test (528.4 KiB, 6.1 KiB over). Both calls run in the module: the Durable Object makes, a web device adopts.
// The raw line is raised by 14 KiB and the gzip line by 6 KiB, since a CI build has landed over a local one.
// A person's own server (crypto objects change `server`, rules 363 to 369: the server proof's members and check, the origin's normal form with its
// IPv4 and IPv6 forms, the fingerprint, `!server` on heads and offers, the kept record's binding, the server key, the nonces and proven activations
// behind handles, and their calls) takes it from 1522830 bytes raw on its main to 1581459 by the same local build with the remapped paths
// (1544.4 KiB, 57.3 KiB more), and from 541270 to 563495 gzipped by this test (550.3 KiB, 21.7 KiB more). The raw line is raised by 56 KiB and
// the gzip line by 22 KiB, as a CI build has landed over a local one. What a refused proof reports beside its code (rule 364) takes it to 1583975
// raw (1546.8 KiB, 2.5 KiB more) and 563850 gzipped (550.6 KiB, 0.3 KiB more), its fault boxed so no operation's result grows: the raw line is raised
// by 2 KiB more and the gzip line stays. The hosts that end in a number, rule G's four places, the re-seal, a connection's forward proofs and the
// members digest take it to 1585555 raw (1548.4 KiB, 1.5 KiB more) and 564671 gzipped (551.4 KiB, 0.8 KiB more): the raw line is raised by 2
// KiB and the gzip line by 1 KiB, to keep the margin a CI build has landed over a local one.
// Linking two people (the people spec's 1.6: the join proof that binds the redeemer's first id and its check, the contact key, the safety
// code, `verify_person`'s `first_id`, and their calls) takes the same local build to 1591691 bytes raw (1554.4 KiB) and 566494 gzipped by this
// test (553.2 KiB). A contact card's box and the NFC tables its names are checked with stay out: a phone's native instance alone seals or
// opens one (rule 51); with them in, the module was 1647155 raw and its data crossed a 64 KiB page. The raw line is raised by 6 KiB and the
// gzip line by 2 KiB, to keep the margin a CI build has landed over a local one.
// The bodies of the items with words (the people spec's 1.8, rule 64: their check, the text a writer makes ready, and their three calls) take the
// same local build from 1591799 bytes raw to 1634287 (1596.0 KiB, 41.5 KiB more) and from 566483 to 586079 gzipped by this test (572.3 KiB, 19.1
// KiB more). Most is the NFC tables, which a person's Sylo needs for every text it sends or opens, so they can't stay out any longer. The
// composites are kept as places in the decompositions: whole, the module was 9.2 KiB larger and its data crossed a 64 KiB page. The raw line is
// raised by 42 KiB and the gzip line by 19 KiB, to keep the margin a CI build has landed over a local one.
// A device's signed log pin (backend API rule 75: the message a key signs and the signature's check) and the cut of a recording part too long for one
// call (crypto objects change `recording-parts-cut`, rule 173, which the Durable Object runs) take the same local build to 1640020 bytes raw (1601.6
// KiB, 5.6 KiB more) and 582092 gzipped. The raw line is raised by 6 KiB, to keep the margin a CI build has landed over a local one.
// A package part's header checked with no key for the backend (the walk to its first value's end, a store's member checks and the call) takes the
// same local build to 1642699 bytes raw (1604.2 KiB, 2.6 KiB more) and 583048 gzipped (569.4 KiB, 0.9 KiB more). The raw line is raised by 2 KiB,
// to keep the margin a CI build has landed over a local one. CI's build gzips to 588889 bytes by this test, 89 over the old line, so the gzip line
// is raised by 2 KiB.
// The check of an account's own talk card, which the backend makes before it stores one, and the vault kind `talk`, which every reader of the
// vault decodes (crypto objects rules 371 to 376), take the same local build from 1642699 bytes raw to 1648609 (1610.0 KiB, 5.8 KiB more) and
// from 588871 to 590403 gzipped by this test (576.6 KiB, 1.5 KiB more). Making the keys, opening a record and checking a contact's card stay
// out: a native instance alone does them. The raw line is raised by 5 KiB and the gzip line by 2 KiB, to keep the margin a CI build has
// landed over a local one.
// A chat's name, running hash and log, and the checks of its key sets, removals and reported messages (crypto objects rules 377 to 381), which
// the chat's Durable Object and the backend make, take the same local build from 1648609 bytes raw to 1685316 (1645.8 KiB, 35.8 KiB more) and
// from 590403 to 604481 gzipped by this test (590.3 KiB, 13.7 KiB more). Every call that signs, seals or opens in a chat, the alert, and whether
// a card was still good stay out: a native instance alone does them. The talk keys a rotation leaves in a phone's kept record (rule 383), which
// the module reads and writes as every core does, take it to 1689004 raw (1649.4 KiB, 3.6 KiB more) and 606159 gzipped (592.0 KiB, 1.6 KiB
// more). The raw line is raised by 40 KiB and the gzip line by 15 KiB, to keep the margin a CI build has landed over a local one.
// Holding a chat's log against the lines its reader knows (crypto objects spec, rule 381: a beginning nobody vouched for, a line that a device made
// that was locked out, and the ids a later pin is compared with) takes it to 1692891 raw (1653.2 KiB, 3.8 KiB more) and 607905 gzipped (593.7 KiB,
// 1.7 KiB more). The raw line is raised by 4 KiB and the gzip line by 2 KiB, to keep the margin a CI build has landed over a local one.
// A group's log, which the chat's object checks before it stores an entry (crypto objects spec, rules 384 to 386: the member entry, who may sign
// what at each place, the lines an invite vouches for, and the form of a group's key set), takes it from 1692793 raw (1653.1 KiB) to 1722435
// (1682.1 KiB, 29.0 KiB more) and from 607774 gzipped (593.5 KiB) to 617821 (603.3 KiB, 9.8 KiB more). The raw line is raised
// by 29 KiB and the gzip line by 9 KiB, to keep the margin a CI build has landed over a local one.
// A browser's chats (crypto objects change `web-talk`, rules 389 to 391) take the same local build with the remapped paths from 1722435 bytes raw
// to 1820836 (1778.2 KiB, 96.1 KiB more) and from 617821 gzipped to 653251 by this test (637.9 KiB, 34.6 KiB more). Measured apart, by leaving
// each out of the module in turn: the talk wrap opened, a web device's talk secret sealed at rest and opened, a card's `head` and the talk handle's
// state, 8.1 KiB raw and 2.6 KiB gzipped; the calls a key page makes with a web device's talk handle (the client protocol's rule 1176), 87.9 KiB
// raw and 32.7 KiB gzipped, of which opening a key set, a message, an invite and a group's names is all but 1.7 KiB: the whole of a chat's reading
// side, which no instance had before. The calls that make or open a full device's keys, a group's beginning, a member entry, the phone's alert
// keys, a talk wrap and the turn's check stay out: a native instance alone makes them. The module is one for every Worker and the key page, so
// every Worker carries the reading side too; a build for the key page alone would keep it out of the Workers' module. The raw line is raised by
// 96 KiB and the gzip line by 35 KiB, to keep the margin a CI build has landed over a local one.
// A web device's store of chats sealed and opened as device-cache envelopes (crypto objects change `web-device-cache`, rule 199) takes the same
// local build from 1820836 raw to 1823901 (3.0 KiB more) and gzipped by 916 bytes. The raw line is raised by 4 KiB, to keep the margin a CI build
// has landed over a local one; the gzip line keeps its margin.
// The key page's module took over these two lines when the one module split in two (the Workers' release module's lines are below): the key
// page's module is the build without the `workers` feature, the bytes the one module was until then (1823901 raw, 654150 gzipped, the same
// file), so they keep their margins.
const KEY_PAGE_RAW = 1786 * KIB;
const KEY_PAGE_GZIP = 640 * KIB;
// The Workers' release module, with the `workers` feature: the module without a key page's calls with a web device's talk handle and its store
// of chats (the client protocol's rule 1176), which no Worker holds a handle for. That takes the same local build from 1823901 raw to 1730177
// (1689.6 KiB, 91.5 KiB less) and from 654150 gzipped to 620366 by this test (605.8 KiB, 33.0 KiB less). The lines come down to the whole KiB
// that keeps about the margin the one module had over a local build, room for what a CI build has landed over a local one: 5.4 KiB raw (it had
// 4.8) and 1.2 KiB gzipped (it had 1.2).
const RELEASE_RAW = 1695 * KIB;
const RELEASE_GZIP = 607 * KIB;
// Every instance starts with its stack (128 KiB, tools/ci/rust.sh) and the module's data, the public suffix list's 150 KB of rules among it;
// one per person's object, so this counts per person. The module's data, the Hub reader's included, crossed a 64 KiB page: 384 to 448 KiB.
const INSTANCE_START = 448 * KIB;

test("the release module stays within its size budget", () => {
  const module = readFileSync(new URL(import.meta.resolve("@sylo/crypto/sylo_crypto.wasm")));
  expect(module.length).toBeLessThanOrEqual(RELEASE_RAW);
  expect(gzipSync(module, { level: 9 }).length).toBeLessThanOrEqual(RELEASE_GZIP);
});

test("the key page's module stays within its size budget", () => {
  const module = readFileSync(new URL(import.meta.resolve("@sylo/crypto/sylo_crypto_key_page.wasm")));
  expect(module.length).toBeLessThanOrEqual(KEY_PAGE_RAW);
  expect(gzipSync(module, { level: 9 }).length).toBeLessThanOrEqual(KEY_PAGE_GZIP);
});

test("a new instance's memory stays within its budget, in either release module", async () => {
  for (const load of [loadModule, loadKeyPageModule]) {
    const crypto = SyloCrypto.instantiate(await load(), { environment: "production" });
    expect(crypto.memoryBytes).toBeLessThanOrEqual(INSTANCE_START);
  }
});
