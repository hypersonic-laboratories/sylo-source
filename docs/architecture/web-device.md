# The web as a scoped device

- **Status:** designed and decided. The first slice's rules are
  written into the specs (below), and the vault-first order ([below](#vault-first-the-order-we-build-in)) in versions 1.61 of crypto objects,
  1.33 of backend API and 1.268 of client protocol; nothing of it is built, and its two-salt claim is provisional, T0 pending (see
  [Unverified](#unverified-short-tests-first)).
- **Specs it changes:** crypto objects 1.27 (rules 246 to 259) and 1.61 (rules 295 and 296; 127, 248, 250 and 252 to 257 amended), backend API
  1.16 (rules 147 to 153) and 1.33 (rules 148 to 153 amended), key release 1.3 (rules 57 to 59), client protocol 1.102 (rules 916 to 918) and
  1.268 (rules 592, 593 and 917 amended). The wire for the vault-first connection comes with its own client protocol minor. Cards and
  own-Chrome views add their own versions when they are written.
- **Lanes:** key (the crypto core, the key-release Worker, the crypto objects and key release specs), api (registration, sessions, scope
  wraps), app (the key page, the join, Devices, sign-out), loop (the edge's view of a web device's connection), ops (the key page's origin and
  its signed releases).

## What it is

Today a browser logs in as a **companion**: a phone or the desktop app approves it with a grant for 12 hours ("Shared computer") or 30 days
("My computer"), and the browser holds a session key and nothing that opens the person's data. It reads through their Sylo, and can't approve,
fill a saved login, pay, sign a routine, connect an account or take over a task into which a sign-in was answered.

"My computer" becomes a **web device**: the browser joins through the same phone approval, shows in Devices, is removed there, and does what a
phone does day to day: approvals, routines, connecting accounts, autonomy, deletions, files, hand-overs; later, Vault fills, codes and cards.
"Shared computer" stays as it is, a 12-hour companion.

**A companion connects accounts (client protocol 1.226).** A grant that names `connectors` among its scopes lets the server hold the keys that seal a
new account's tokens for as long as the grant lives, and the browser finishes its own connection on them: no device is asked. So what a browser may do
is held narrow where it connects, not left to a device that is not there. It connects for reading alone (`level` `read`, and a record with `permissions`
of `read` so that a higher level is raised only by a presence key's approval on a device), an account that is already connected keeps every class the
person allowed and its grant at the provider, and the flows a grant started end with it. The browser is told, content-free, which connections the server
holds (`connections_held`: id, connector, backend, lapsed), never a token, a label or a level; removing an account, changing its level and
pre-approvals still need a full device. A grant that lacks `connectors` connects nothing and is sent neither the list nor the connectors on offer.

What it is not: a browser holding the account's root key (ARK). A device today receives the ARK when it joins, and the ARK derives the
identity key that signs every bundle head. In a page we serve, one script injection, one bad dependency or one malicious deploy would take
the ARK, and with it the account until the person rotates the root key: its holder can add its own device and fork the chain, and
the recovery words alone can't undo it. A rotation can (the crypto objects spec's change `rotate`, rules 330 to 343), which the backend
and both objects take; no app offers one yet. So the browser is a **scoped device**: listed in the bundle like any device, holding the secrets of the
scope epochs it needs and never the ARK.

## The model

A web device is a bundle entry with `web`, `until` and `recipient` beside its `id` and `keys` (crypto objects rule 246). It holds:

| What | Where | What it does |
|---|---|---|
| **Background key** (ES256) | WebCrypto, not extractable, in the key page's storage | Connection proofs, session, sub- and renewal intents, request proofs, its own retire. Copied with the browser profile, so it signs nothing that opens data or acts (rule 250) |
| **Presence key: a passkey** (`webauthn-es256`, role `passkey`) | The computer's platform authenticator: Touch ID, Windows Hello or its PIN | Approvals, routine and task intents, pre-approvals, request proofs that need a presence key. Every signature is a WebAuthn assertion with user verification, checked against the key page's origin and relying party (rules 247 to 249) |
| **Recipient key** (X25519) | Sealed at rest in the key page's storage | What new epochs' secrets are sealed to, as scope wraps (rule 256) |
| **Scope secrets** of `vault` first (version 1.61), then `core`, `conversation`, `connectors`, `files`, `profile` | Sealed at rest under the passkey's PRF output: `vault` under the purpose `vault`, the others under `unlock` (rule 252) | Everything it reads and writes. Never `workspace` or a routine's scope; an intent it signs never names `vault`, which is never released to the server (rule 253) |
| **Never** | | The ARK, the DataKey, the identity key, the recovery words. So it never signs a head, recovers the account or approves another device |

**At rest,** every secret is sealed under a key derived from the passkey's PRF output (WebAuthn's `prf` extension), so a copy of the profile
opens nothing without the person's check on that computer (rule 252). **In memory,** secrets live only in the key page while it is unlocked:
from a passkey unlock until 15 minutes without use (up to 60 by choice), the tab closing or sign-out (client protocol rule 917).

**The key page** is a separate origin (`keys.sylo.im`, `keys.staging.sylo.im`), embedded in the app as a cross-origin frame. It is a small
bundle of its own: the Rust core's WebAssembly, the key store, the unlock and passkey ceremonies, and its own confirmation sheet, which words
every approval, fill and payment from the canonical action object, so the app's origin can neither word nor swap it. Its narrow
`postMessage` interface (`unlock`, `lock`, `signSession`, `openRecords`, `sealRecords`, `approve`, and later `fill`, `pay`, `code`) checks the
caller's origin; secrets never cross it, only the plaintext the app must show, as for a companion today. The passkey's relying party is the
key page's own host and verifiers pin its origin, so a script on the app's origin can't ask for an assertion, nor produce a presence
signature anyone accepts, even with the person's finger on the sensor. The key page asks for the passkey from its frame only while the
browser reports the frame visible and unobscured, and otherwise from a window of its own, so the app's origin can't hide the sheet and steer
the person's tap (backend API rule 147). It also uses its own window whenever its frame isn't directly under the app with the app as the
top-level page (the app inside HQ, or a browser that doesn't name the frame's ancestors), since a framed assertion counts only under the app's
own top origin (crypto objects rule 249). It signs request proofs only for the routes a web device may call, and never hands the app a
connector's token.

**Joining.** The browser checks for a platform authenticator with user verification and PRF before it offers "This computer, as a device";
without them it is offered only Shared computer. The key page makes the passkey and the device's keys, then pairs as a device does (CPace on the
code), offering its web entry with a **join proof**: a passkey assertion over the pairing id and the entry, which binds the entry and its passkey
to this pairing (rule 254). It is not a phishing defence: someone given the code can make a join that passes on the real key page in their
own browser, so the defence stays the one every pairing has, the person's own code and the joiner's label and place on the approving sheet. The phone shows "This computer, as a device" with what it
will hold, for how long and whether the passkey is synced, approves with Face ID or the passcode, and sends a head adding the entry and the
secrets of its scope epochs in place of the ARK (rule 255). The backend gives it a device session capped at its `until`.

**Living.** The web device connects as a client, not a companion, so the companion's limits lift by role (client protocol rule 916), with
three limits of its own: its connection carries nothing of the person's until a session from an unlocked key page passes, since a copy of
the profile holds the background key that proves it; it sends none of the person's unsigned word (Transcendence, deletions, the remote frames
and the rest), which waits for a later version to carry a passkey approval; and its request proofs never reach the routes that change the
account's keys or answer a pairing (backend API rule 148). Its passkey signs no request proof or cancel in this version, since neither could be tied to this browser's own
key: stopping a routine for good, and the few requests that need a presence key, stay on a phone or the desktop app. When a
full device adds an epoch of a scope the web device holds, it posts a scope wrap of the new secret for each web device; the backend can't
forge one that counts, since the web device checks each secret against the identity-signed head (rule 256). A web entry lasts 30 days; a phone
or the desktop app renews it with the person's presence, from 3 days before (rule 251). Verifiers treat a web device past its `until` as
removed, whatever the backend says.

**Leaving.** Sign-out wipes the key page's storage and sends a **retire**, a cancel naming its own device that its background key signs: the
Durable Object, the key-release Worker and the backend record it and refuse the device from then on (rule 258). Removal from another device is
as for any device, plus a **new epoch of every scope it could hold** in the same head (rule 257), so nothing written afterwards opens with what
it held. A retired or expired entry is dropped, with the same rotation, by the next head a full device signs.

**Recovery is unchanged.** Words, ARK wraps and recovery stay on phones and the desktop app; the web app never takes recovery words. A web
device's session intents are stamps, so a person who only uses the web keeps their routines running (key release rule 57).

## A companion's cache

A browser logged in as a companion keeps the app's cache (the newest messages, the feed, the journal and the other kept pages, at most 8 MB) so a reload draws what
the person last saw at once and the sync only brings what is new. The cache's shelf (IndexedDB) encrypts every value with an AES-GCM key made for that login:
WebCrypto makes it non-extractable and it lies in the companion's own database beside the session key. It is made with the login, never outlives it, and
every way a login ends (ended, expired, removed, signed out, lost, refused) deletes it first, before anything else is awaited, so whatever was written is bytes
nothing opens. A new pairing deletes it too, and a cache is owned by one login (`web.<account>.<grant id>`), so another login on the browser opens nothing.
A login that ends within a day, which every "Shared computer" login does, keeps no cache at all. It holds only what that login reads. A non-extractable key
protects nothing against someone reading the profile's files, and nothing against script on the origin; both already read the whole history, and neither is
new. A login ended remotely while the browser is closed leaves the cache until the next load finds it ended and deletes the key.

## Vault first: the order we build in

Decided 2026-11-06, to answer how Sylo can sign in to websites without asking every time, and from computers that are not phones. A
fill needs the `vault` scope secret and a presence check on the device that seals it, and today only a phone or a Mac with Touch ID holds both.
So the **first** web device holds the `vault` scope alone, in place of five scopes first and the Vault last. A browser that joins this way keeps
its companion login for everything it does today, and beside it, on the key page, gains a scoped device whose only job is to seal fills. What
the later slices add (the other scopes, the client role, sessions, approvals, routines, key release) lands on the same entry afterwards: the
join carries its `scopes` (crypto objects rule 254), so a later head or scope wrap adds scopes to the same device without a new join.

- **What it needs:** the join with `scopes` `["vault"]` (rules 254 and 255); scope wraps and retire, with rotation including `vault` (rules 256
  to 258); a connection of its own from the key page to the edge, proved by the web entry's background key and unlocked by the unlock
  statement (below); the backend's allow-list of the routes its request proofs reach (backend API rule 148); the key page's background key,
  join secrets, `vault` records and fill engine; the phone's approving sheet, the web's "Let this computer sign in for you", Devices and
  sign-out.
- **What it skips,** and why that is safe: no session, client role or key release, because `vault` is never released to the server and the
  vault-only device signs no session or sub-intent; no approvals, routines, connectors or files, which need the other scopes.
- **Unlock.** One WebAuthn assertion does the user verification, both PRF outputs (`unlock` and `vault`; rule 252) and the signature of an
  **unlock statement** (`web-unlock`, rule 295) that names a fresh key held in the key page's memory alone. Every connection of the device
  presents the statement and a **resume proof** that key signs over that connection's challenge (`web-resume`, rule 296), so a socket that
  drops and returns needs no second touch. A statement is good for 12 hours, ends when the person locks, and a copied browser profile, which
  holds the background key but neither the unlock key nor a statement, answers nothing. The edge takes a sign-in answer only from an unlocked
  connection (client protocol rule 917 and its wire minor).
- **The presence class `passkey`.** The computer's own user verification is a presence class of its own, accepted for saved logins wherever `biometric` is, and by the card store as
  `biometric` and `passcode` checks are (crypto objects rules 155 and 250; client protocol rules 592 and 593). It is a class of check, not a key role: a desktop
  computer's own check is a device-local one, defined with the Windows and Linux work that follows this one.
- **At Transcendence, no ask** (client protocol rule 593) while unlocked; below it, a card on that computer with the passkey check on the
  first use of a login in a run. Locked, one touch unlocks, then as unlocked. The phone is needed once to approve the join, once a month to
  renew, and to remove the device; never to fill.

## Threat model

| Threat | Companion today | ARK in the browser (refused) | Scoped web device |
|---|---|---|---|
| **Script injection on the app's origin** | Uses the session key while open; reads what the grant shows through the person's Sylo | Takes the ARK: the account for good, every scope, the Vault, its own device added; recovery can't fix it | Reads what the app shows, as today. Can't reach secrets (another origin) and can't make a presence signature (pinned origin and relying party): no approval, fill, payment or routine without the key page's own sheet and the person's check. Can't send the person's unsigned word (client protocol rule 916) or hide the key page's sheet to steer a tap (backend API rule 147) |
| **Script injection on the key page** | Not applicable | Not applicable | Scope secrets after an unlock, never the ARK. A tiny bundle with no third-party code and a signed manifest makes it hard; removal with rotation bounds it |
| **A malicious deploy, or a breached host** | Reads while open | Takes the ARK at the next load | Takes scope secrets at the next unlock. The honest limit, worse than native, whose code arrives signed by the store or the updater. Mitigation: the key page's service worker refuses an update not signed by an offline release key; trust on first use remains |
| **A malicious browser extension** with access to our origins | Reads the page, drives the app | Total | Reads plaintext; if allowed on the key page too, reads its memory while unlocked and can drive passkey prompts. No real defence on the web, as for any web password manager; a short unlock and a warning on the approving sheet |
| **A stolen or shared laptop, its profile copied** | The session key works for anyone at that browser for up to 30 days. Its cache of the newest pages (see "A companion's cache" below) is encrypted under a key the browser cannot export but keeps in the same profile, so a copy of the profile opens it as it opens the login; a login ended remotely while the browser is closed leaves that cache until the next load deletes it | The ARK under a WebCrypto key in the same profile: opened | Nothing opens without the platform authenticator (PRF). Whoever knows the computer's password can unlock, as with the desktop app there. The background key proves a connection that gets nothing until an unlocked session passes, and its request proofs reach no route that changes keys |
| **Phishing a pairing** | The same CPace and warning | The same | The same. The join proof binds the entry to the pairing but is no phishing defence: a relayed code lets someone else's browser join on the real key page |
| **A synced passkey used elsewhere** (a shared or taken passkey account) | Not applicable | Not applicable | Assertions from another computer open nothing (the secrets stay in this browser) and count only on a connection or request this browser's background key proved (crypto objects rule 250) |
| **A breach of the key page at the join** | Not applicable | Not applicable | No attestation is checked, so it can list a software key as the passkey, whose signatures need no person, until the device leaves |
| **Connector tokens read while it held `connectors`** | Not applicable | Not applicable | Rotation protects only what is written afterwards; tokens already written stay valid until those accounts are connected again, which Devices offers after a removal |
| **Session length** | 12 hours or 30 days of reading | Unlimited | 30 days unless renewed, a 15-minute idle lock, a passkey unlock at each load |

**The eight conditions** the design is acceptable under, all of them:

1. **No ARK in any browser:** scope secrets only, and never an identity key on the web (crypto objects rule 253).
2. **The key page on its own origin,** served with this policy, and with HSTS with preload, `Cross-Origin-Opener-Policy: same-origin`,
   `Cross-Origin-Resource-Policy: same-site`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a `Permissions-Policy`
   granting only `publickey-credentials-get` and `publickey-credentials-create`:

   ```text
   default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src <our API> <our edge>; frame-ancestors https://app.sylo.im https://admin.sylo.im;
   base-uri 'none'; form-action 'none'; object-src 'none'; require-trusted-types-for 'script'
   ```

   The second ancestor is HQ, the team's own dashboard behind Access, which frames the app; a browser checks every ancestor, so without it the
   key page can't load in the app there. That adds no reader: an ancestor of another origin can't read the key page, the page answers only the
   app's messages, and the passkey prompt is the browser's own. A preview or local key page keeps its app as its one ancestor. Inside HQ
   every passkey ceremony (the unlock, an approval, a sign-in's check) runs in the key page's own window, never in the frame, so what it signs
   names the key page as its top origin and verifiers take it.

3. **The app's origin hardened too,** for companions now as well: no third-party script (reCAPTCHA never loads there; the web has no sign-up),
   `script-src 'self' 'wasm-unsafe-eval'`, Trusted Types, `frame-src` the key page only, `frame-ancestors` HQ's origin alone, and the same transport
   headers. The app's origin sends these from `apps/app/public/_headers`; its `frame-src` names the key page once that exists.
4. **Subresource integrity** on every script and WebAssembly load of the key page, with the real control a **signed release manifest** its
   service worker pins (backend API rule 147).
5. **A passkey with user verification, origin-pinned,** for every presence signature; a PRF-gated unwrap at each unlock, which with the
   vault-first device is also the unlock statement (crypto objects rule 295), and the passkey check on the first use of each login in a run
   below Transcendence. The key page also draws the sign-in card itself (client protocol rule 593), and a paired Chrome's request is placed there by the hands grant (rule 592).
6. **A 15-minute idle lock and a 30-day `until`.**
7. **A new epoch of every scope it held** when a web device leaves (crypto objects rule 257).
8. **Shown honestly** in Devices: "web, keys in software, opened with this computer's passkey", and synced or device-bound as its flags say
   (crypto objects rule 259).

**Compared with native.** With these, a web device keeps native's presence and at-rest properties (a hardware authenticator, user
verification, origin binding), and stays weaker on code integrity (code fetched from us, trust on first use) and on extensions.

## Decided

- **No root key in the browser.** The browser is a scoped device.
- **The key page on its own origin** ships with the first release of web devices, not later.
- **Shared computer** stays as today's 12-hour companion.
- **Web devices last 30 days,** renewed from the phone, with a **15-minute idle lock**.
- **At most 4 web devices** per account (a head holds at most 16 devices).
- **The key page has a signed release manifest,** checked by its service worker against an offline release key.

## Slices

| Slice | What | Rough effort | Security |
|---|---|---|---|
| Origin hardening (landed) | Headers for the app's origin (condition 3); reCAPTCHA off the web build's paths; a CSP report route on our own edge | 3 days | Not deep, security-relevant |
| **Vault first** (decided 2026-11-06, before the first release) | The `vault`-only web device end to end: the specs (crypto objects 1.61, backend API 1.33, client protocol 1.268), the join with `scopes`, scope wraps, retire, the unlock statement and the `passkey` class in the core, the backend's allow-list, the edge's vault connection, the key page's vault records and fill engine, the phone's approving sheet, the web's join and unlock, Devices and sign-out | Several pull requests, each deep-gated | Deep |
| 1. Specs and the core | The rules above; the core's `webauthn-es256` verification, web entries, the join proof, scope wraps, retire, `until` and rotation, wherever the core verifies (the Durable Object, the key-release Worker, the backend, devices) | 2 weeks | Deep |
| 2. The key page | Its Worker and bundle, the `postMessage` interface, passkey registration with PRF, sealing at rest, the idle lock, its own sheet, the signed manifest and its service worker, its headers | 2 weeks | Deep |
| 3. Join, Devices, sign-out, removal | The approving sheet; the browser's device join; the backend's `web` registration and capped session; the device list; renewal; retire; removal with rotation | 1.5 weeks | Deep |
| First release | A web device for everything but the Vault and cards | After 1 to 3 | The security pass on 1 to 3; owner checks on desktop and mobile web |
| 4. The Vault | Moved ahead of the first release: see Vault first above. What remains here: add, edit and import on the web | 1.5 weeks | Deep |
| 5. Cards | A per-processor check of browser requests first; the card list, approval and payment from the key page, with "Pay on your phone" written into the spec where a processor refuses | 1 to 2 weeks | Deep |
| 6. Own-Chrome views | The extension verifies a web device's `view-offer` | 3 to 4 days | Deep |
| 7. Review | Chrome, Safari and Edge on macOS and Windows; an outside review of the key page | 1 week | Before real data |

## Slice 1, step by step

Each step is one pull request, deep-gated, with its tests; the specs' new vector cases land with the step that first runs them.

1. **Passkey signatures in the core.** `webauthn-es256` keys, the passkey-signed object (`body`, `sig`, `ad`, `cd`) in `decode_object`, and
   `verify_passkey` with its environment table, wired into every signature check that takes a head's key.
   Tests: `crypto/core/src/webauthn_tests.rs` (`verify_passkey` accepts a real assertion recorded from Chrome and Safari; refuses another origin,
   a cross-origin `topOrigin` that isn't the app's, another relying party, UP or UV clear, AT set, a high s, a challenge of another body, `cd`
   with a repeated member); new `crypto-objects` vector cases `verify-passkey-*` and `decode-passkey-signed-*`; `decode_tests.rs` (a passkey
   object to a verifier of the old form is `invalid_object`).
2. **Web entries in the chain.** `web`, `until`, `recipient`, the `passkey` role, at most 4 web entries, `until` at most 30 days from its head
   (`wrong_until`), expiry as unlisted, and rotation on dropping a web entry (`rotation_missing`).
   Tests: `chain_tests.rs` (`web_entry_shape_*`, `fifth_web_entry_refused`, `until_too_far_refused`, `until_renewal_moves_cap`,
   `expired_web_key_is_unknown`, `drop_without_rotation_refused`, `drop_with_rotation_accepted`); vector cases `verify-bundle-web-*`.
3. **What a web device may sign.** Rule 250's roles in intents, approvals, request proofs and cancels; a `passkey` approval reported as
   `passkey`, which rule 155 takes as a `biometric` key's (crypto objects change `passcode-approves-payments`; before it, as a `passcode`
   one, refused).
   Tests: `api_tests.rs` (`web_background_cannot_cancel_routine`, `web_passkey_signs_routine_intent`, `web_passkey_cannot_sign_device_change`),
   `card_tests.rs` (`passkey_class_approves_a_card_payment`); vector cases `verify-intent-web-*`, `verify-approval-passkey-*`.
4. **The join.** `web-join` in the offer, `open_offer` checking it, and `open_transfer` taking `scopes` in place of `ark`.
   Tests: `pair_tests.rs` (`web_offer_without_join_refused`, `join_of_other_pairing_is_wrong_pairing`, `join_of_other_entry_is_wrong_device`,
   `web_transfer_with_ark_refused`, `web_transfer_extra_scope_refused`, `web_transfer_missing_epoch_refused`,
   `web_transfer_wrong_secret_is_key_mismatch`); `flow_tests.rs` (`phone_pairs_web_device_end_to_end`); vector cases `open-offer-web-*`,
   `open-transfer-web-*`.
5. **Scope wraps and retire in the core.** `seal`/`open_scope_wrap` with rule 256's checks, and a cancel naming `device` (rule 258).
   Tests: `envelope_tests.rs` (`scope_wrap_round_trip`, `scope_wrap_planted_secret_is_key_mismatch`, `scope_wrap_other_device_context_refused`);
   `api_tests.rs` (`retire_by_own_background_key`, `retire_of_other_device_is_wrong_device`, `retire_of_full_device_refused`); vector cases
   `open-scope-wrap-*`, `verify-cancel-device-*`.
6. **The key-release Worker.** Passkey-signed routine and task intents and deposits, web stamps, `until` and retire records (key release rules
   57 to 59). Tests: `apps/keyrelease/src/worker.test.ts` (`redeems_routine_signed_by_web_passkey`, `web_stamp_counts_for_inactivity`,
   `refuses_after_until`, `retire_refuses_and_deletes_deposits`, `retire_survives_pin_reset`); `vectors.test.ts` runs the new cases.
7. **The backend.** The `web` registration and its capped session, `put_scope_wrap` and `get_scope_wraps`, `post_cancel` with `device`, and
   removal deleting wraps (backend API rules 148 to 151). Tests: `apps/api/src/v1/devices.test.ts` (`web_platform_only_for_web_entry`,
   `web_session_capped_at_until`, `retired_device_proof_refused`); `scope-wraps.test.ts` (`put_checks_context_and_recipient`,
   `get_only_by_that_device`, `wraps_deleted_with_device_and_epoch`); `pairings.test.ts` (`web_approval_gives_device_session`);
   `vectors.test.ts` and `core-vectors.test.ts` run the new cases.
8. **The edge and your Sylo.** A web device's connection as a client's; closing it and dropping its keys at `until` or a retire (client protocol
   rules 916 and 918). Tests: `apps/edge/src/web-device.test.ts` (`web_device_sends_session_not_companion`,
   `closes_at_until_and_sends_device_removed`, `retire_from_cancel_route_closes`); `companion.test.ts` stays unchanged and passing.

Steps 1 to 5 are the crypto core and come first, in order; 6, 7 and 8 can then run side by side.

## Unverified: short tests first

Each is a day or two, done before the slice that needs it, with its result written here.

**T0, for the vault-first device: provisional, T0 pending.** Two claims the vault-first specs rest on have not been measured yet, and the
specs are written as if both hold. (1) **Two salts in one assertion:** a platform passkey's `prf` extension returns both `eval.first` (purpose
`unlock`) and `eval.second` (purpose `vault`) in the same assertion that has user verification and signs the unlock statement (crypto objects
rules 252 and 295), on Chrome and Safari on macOS and Chrome and Edge on Windows 11 with Windows Hello. If a browser returns only the first
output, rule 252's two purposes and the single unlock gesture have to change (two assertions, or one key for both purposes) before the key page
is built on them. (2) **Passkeys in the cross-origin key page frame** (below). Until the tests are run by hand with the person's finger (about
ten minutes on Bison and a Windows 11 computer), neither result is recorded here.

- **Passkey PRF and largeBlob across browsers** (before slice 2). *Method:* a static test page on an HTTPS origin of a test domain registers a
  platform passkey with user verification required and the `prf` extension (`eval.first` a fixed salt) and `largeBlob` (`support:
  "preferred"`), then asserts with the same salt twice and another salt once, and writes and reads a large blob. It records the extension
  results (`prf.enabled`, the output's length, whether two assertions with one salt agree and two salts differ; `largeBlob.supported`, written,
  read back), the UV, BE and BS flags, and the browser and system versions. Run by hand on Safari, Chrome, Edge and Firefox on a current macOS
  (iCloud Keychain and the browsers' own passkey stores) and Chrome, Edge and Firefox on Windows 11 (Windows Hello), plus Chrome on Linux,
  which should be offered only Shared computer. A Chrome virtual authenticator (DevTools protocol) tests the page's own logic, never a
  browser's support. *Passes* where PRF gives the same 32 bytes for one salt across assertions, with UV set; largeBlob is recorded as the
  fallback for where PRF is missing.
- **Passkeys in the cross-origin key page in Safari** (before slice 2). *Method:* the same test domain serves an app page on `app.` that frames
  a key page on `keys.` with `allow="publickey-credentials-get; publickey-credentials-create"`. In the frame, after a click inside it: register
  a passkey (create in a cross-origin frame), assert with PRF, and write and read IndexedDB; then reload, and open the key page top-level to see
  whether it finds the same storage. Record `clientDataJSON`'s `origin`, `crossOrigin` and `topOrigin`, which the verifier relies on, on
  Safari, Chrome, Edge and Firefox on macOS and Windows. *Passes* where both ceremonies work in the frame with the frame's own origin and
  storage persists. Where creating in a frame fails, the fallback is registering in a top-level window of the key page, opened from the app.
- **Card processors taking requests from a browser** (before slice 5). *Method:* for each recogniser the build ships (Stripe, Shopify,
  Braintree, Mercado Pago), first a preflight by hand (`curl -X OPTIONS` with an `Origin` of the test key page, the request's method and the
  headers it sends) to read `Access-Control-Allow-Origin` and `-Headers`; then the recogniser's real request, in the processor's test mode
  with its test card, sent by `fetch` from the test key page in Chrome and Safari, as the core's HTTPS client would send it. Record whether the
  preflight passes, whether the processor checks `Origin` against the merchant's own allowed origins (as client keys often do), and whether
  the answer is readable. *Passes* where the payment completes and its answer reads as the recogniser says. Where it fails, that processor's
  cards are paid with "Pay on your phone", never proxied through our servers.

## Not in this design

A web device approving another browser or device, recovering the account, or taking recovery words; cards' rules, which come with their slice (the Vault's are the vault-first work above); attestation of where a passkey lives; a web device on a computer without a platform authenticator, which gets Shared
computer.
