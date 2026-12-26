# @sylo/crypto-mobile

The Rust crypto core on iOS and Android. `createSyloCrypto(options)` gives `@sylo/crypto`'s `SyloCrypto` over a native instance of the core,
so the app's device code is written once against `SyloCrypto`. On a phone the instance comes from here; the web build makes it from the
WebAssembly module with `SyloCrypto.instantiate`. Every keyed operation runs in Rust, and JavaScript holds handles and public values.

The instance itself is `crypto/native`'s (`sylo-crypto-native`), which the desktop app links too: its refusals, its HTTPS client and its
read of an export file live there, with their tests. This crate is uniffi's layer over it and adds no behaviour of its own.

```ts
// crypto.native.ts: the phones
import { createSyloCrypto } from "@sylo/crypto-mobile";
export const makeCrypto = (environment: Environment): SyloCrypto => createSyloCrypto({ environment });

// crypto.web.ts: the web build
import { SyloCrypto } from "@sylo/crypto";
export const makeCrypto = (environment: Environment): SyloCrypto => SyloCrypto.instantiate(webModule, { environment });
```

## What differs from the web build

- **A phone's device keys are the platform's.** The app makes them in the Secure Enclave, StrongBox or the TEE (its key module,
  `apps/app/modules/sylo-keys`) and hands the core only their public halves: `createDevice`, `recoverDevice` and `deviceFromDev` give a
  `PlatformDevice`, whose `prepare` builds what a key signs and whose `finish` takes the platform's DER signature back (`@sylo/crypto`'s
  README has the surface). What the device keeps between launches (the account's root key, its id, its keys' public halves) the core seals
  to the platform's vault key, and opens with that key's ECDH answer to a point it blinds, so the root key never passes through JavaScript.
  Such a device isn't listed `dev`, so production takes its chain.
- **A phone's instance refuses the calls that would move key material between the core and JavaScript.** The Rust side refuses them,
  whatever the JavaScript side asks (`REFUSED` in `../native/src/lib.rs`): a dev device's file (`DevDevice.export`), a service key's secret
  (`createServiceKey`, `importServiceKey`), the key-release Worker's master secret (`createKeyRelease`, `importKeyRelease`) and a person's
  server's identity key (`createServerKey`, `importServerKey`). Each throws `SyloCryptoError`.
- **A dev device's file goes in once.** Phones kept a dev device's file in `expo-secure-store` before their keys moved to the platform.
  `importDevDevice(file)` stays open so such a phone can hand its account to a platform device (`deviceFromDev`), inside the core, and then
  delete the file; it goes on the refusal list once no phone keeps one.
- `memoryBytes` is 0: a native instance gives memory back as it goes. `renew()` ends the native instance and makes a new one.
- **A phone's instance has an HTTPS client of its own** (`../native/src/https.rs`), for the one call that sends a card from the person's card store
  to its processor (`PlatformDevice.payWithCard`, with the code `SyloCrypto.holdCardCode` holds in the core), so the card never passes
  through JavaScript or the platform's network stack. That call is the instance's one asynchronous call (`cardPay`, a promise): it takes the
  purchase and the code out of the instance at once and sends from a thread of its own, so the JavaScript thread and the instance's other
  calls go on during the exchange; the synchronous `call` sends no card. It speaks TLS 1.3 alone (rustls, on
  ring's primitives) under Mozilla's root certificates compiled in (`webpki-roots`), and nothing else: no proxy, no redirect followed, no
  cookie, no retry, one deadline over the whole exchange, and the request's host checked byte for byte against the approved one before it
  connects. Its tests run it against a local TLS server with a test root of their own. The WebAssembly module has none.
- **An iPhone's notification extension opens a sealed notice with three C functions** (`src/notice.rs`: `sylo_notice_request`,
  `sylo_notice_open`, `sylo_notice_free`, over `../native/src/notice.rs`), linked from the same static library, with no instance, uniffi or
  JavaScript. The app's core seals the phone's notice keys (`device.seal_notice_keys`: the current `conversation` and `core` epochs, and the
  previous ones for 75 minutes after a turn) to a Secure Enclave key of a keychain group the app shares with the extension alone; the
  extension hands the core the sealed item and that key's answer to a blinded point, and gets back only the notice's JSON (backend API spec,
  rule 109), so the keys never reach its Swift. A chat's alert opens the same way with three more (`src/alert.rs`: `sylo_alert_request`,
  `sylo_alert_open`, `sylo_alert_free`): the talk handle seals the alert secret and the people the phone knows to that key (`talk.seal_alert_keys`,
  crypto objects spec, rule 382), and the extension gets back what the alert says and its sender's name. Android's background task asks its
  instance (`alert.request`, `alert.open`). The extension and its config plugin are `apps/app/modules/sylo-keys/notice-extension/` and
  `apps/app/plugins/with-sylo-notice-extension.js`.
- **A phone's instance reads an export file itself** for `PlatformDevice.importLogins({ file: { path } })` (crypto objects spec, rule
  194): `Instance::import_logins` reads the file at the path the person picked, at most one byte past the 5 MiB limit, and runs the import on
  it, so none of its passwords passes through JavaScript. The WebAssembly module takes the file's bytes instead.
- Randomness comes from the operating system through `getrandom` (`getrandom(2)` on Android, the system generator on iOS), never from
  JavaScript.

## How it fits together

| Part | Files | From |
|---|---|---|
| The native instance: an `Instance` that takes the WebAssembly module's calls (the same tapes, through the same dispatcher in `crypto/wasm/src/ops.rs`), refuses the ones that would move key material, and sends a card with its own HTTPS client | `../native/` | ours |
| The Rust binding: uniffi's export of that `Instance` and its `Outcome`, the same calls and nothing more | `src/`, `tests/`, `Cargo.toml` | ours |
| The TypeScript and C++ bindings, and the turbo module's glue for Android and iOS | `ts/generated/`, `cpp/`, `android/src/main/java/`, `android/cpp-adapter.cpp`, `ios/` | generated by uniffi-bindgen-react-native (`scripts/ubrn.sh`) |
| The entry point, the adapter onto `SyloCrypto`, the codegen spec, the iOS class's header, and the native build files | `ts/index.ts`, `ts/adapter.ts`, `ts/NativeCryptoMobile.ts`, `ios/CryptoMobile.h`, `android/build.gradle`, `android/CMakeLists.txt`, `CryptoMobile.podspec` | written from ubrn's templates and kept (`noOverwrite` in `ubrn.config.yaml`) |
| The check app: every vector case and a phone's flow, run through all of the above on an emulator or a simulator | `../mobile-check/` | ours |

The app links the module like any React Native library, through Expo's autolinking: Android builds `android/` with CMake and links the
Rust core's static library for each ABI from `android/src/main/jniLibs/`; iOS builds the pod and links `build/SyloCryptoMobile.xcframework`.
Neither folder is committed: `tools/ci/rust.sh` builds them, below.

## Building the libraries

From the repository root, once the crate gates have passed in the same place (`tools/ci/rust.sh gates`):

```
tools/ci/rust.sh mobile android release    the release library for each ABI, into android/src/main/jniLibs/
tools/ci/rust.sh mobile ios release        the device's and the simulator's, as build/SyloCryptoMobile.xcframework (macOS with Xcode)
tools/ci/rust.sh mobile <platform> vectors the test build, with the core's vector dispatcher and test-only inputs, for the check app
tools/ci/rust.sh mobile <platform> tests   the binding's Rust tests for the emulator (x86_64) or the simulator
```

Each needs its targets installed (`rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
i686-linux-android`, or `aarch64-apple-ios aarch64-apple-ios-sim`, from `crypto/`). A static library links nothing, but ring, under the
HTTPS client, compiles C and assembly: Android's builds take the NDK's clang and `llvm-ar` at `ANDROID_NDK_HOME`, and the tests for the
emulator link with that clang too; iOS's take Xcode's.

CI's `mobile` workflow (`.github/workflows/mobile.yml`) builds them on GitHub's runners, Linux for Android and macOS for iOS, after the crate
gates, and keeps the release libraries for a week in the CI bucket as `kept/<run id>/sylo-crypto-mobile-android.tar.gz` and
`sylo-crypto-mobile-ios.tar.gz` ([`docs/ops/ci.md`](../../docs/ops/ci.md#runners-and-how-jobs-hand-files-on)), which other workflows reach
by calling it. The app's phone builds are to take them from there before `eas build`, so EAS packages the app and links these
libraries and never compiles Rust.

## Tests

- `cargo test -p sylo-crypto-mobile` (in `pnpm test:rust` and `pnpm check:rust`): the binding natively. `tests/vectors.rs` runs every case
  of the crypto objects spec, and the backend API spec's cases of the operations the core implements, through `Instance::call`, with the
  vector files compiled in; `tests/device.rs` runs a phone's flow with platform keys (the library's P-256 keys standing in for the
  hardware), its device reopened from its vault, recovery on a second phone and a dev device's file handed over; `src/tests.rs` that each
  refusal comes through the binding by name and that an ended instance stays ended.
- `cargo test -p sylo-crypto-native`: the instance without uniffi. `src/tests.rs` the refusals, how an instance ends and its randomness;
  `src/card_tests.rs` a purchase from the card store and an export file read by its path; `src/https/tests.rs` the HTTPS client against a
  local TLS server with a test root of its own.
- `scripts/on-device.sh tests android|ios`: both crates' test binaries on a running emulator or simulator.
- `scripts/on-device.sh check android|ios <build>`: the check app on one, with the test build's libraries. Its line in the device's log must
  show every vector case, every step of the flow and of the app's key module (which the check app links from `apps/app/modules`) passing,
  through the generated bindings, the native modules and Hermes.
- `pnpm --filter @sylo/crypto-mobile test`: the adapter in Node, over the WebAssembly module standing in for a native instance (the same
  calls, the same tapes). It needs the built `.wasm` files (`pnpm build:wasm`).

## Regenerating the bindings

After changing the interface the Rust crate exports, run `crypto/mobile/scripts/ubrn.sh` and commit what it changes. It builds ubrn's
command line from the installed npm package's source, with `ubrn.Cargo.lock`, and generates from a build of the crate for this machine.
A new version of uniffi-bindgen-react-native needs that lock resolved again for it, with every crate at least 7 days old.
