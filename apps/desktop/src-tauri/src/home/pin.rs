//! The runtime component this build runs: Cloudflare's workerd at the version `apps/home` runs and tests your Sylo on, the one pnpm-lock.yaml
//! pins for it (wrangler's), and for each program (each Mac architecture's, and Windows' on x64) the SHA-256 of its code. Compiled in, so an app
//! only ever runs the runtime it was built and tested with.
//!
//! - **The version** is the lockfile's workerd for `apps/home`: the one its bundle boots on and its proofs pass on. `tools/src/home-component.test.ts`
//!   fails when the two disagree, so a workerd bump moves the pin in the same pull request.
//! - **The packages** are Cloudflare's npm packages the programs come from, named with the integrity the lockfile checks them by. The release
//!   step (`tools/ci/rust.sh desktop home-component`) takes each program from its package by that integrity and nothing else, and the test
//!   ties these to the lockfile's entries.
//! - **The digests** are of each program's code as we sign it (`component::code_digest`), so re-signing doesn't change them and each is fixed by
//!   Cloudflare's program alone. A Mac's is of the whole Mach-O up to its code signature, with the three sizes signing sets (the signature's own,
//!   and `__LINKEDIT`'s in the file and in memory) read as zero; what Security then checks is the signature: ours, under the hardened runtime,
//!   with exactly its architecture's entitlements. Windows' is of the PE as Authenticode hashes one: everything up to the end of its last
//!   section but the checksum and the certificate table's entry, with nothing after but the certificate table itself, so it is the same signed
//!   or not. `node tools/src/home-component.ts pin <folder>` prints these lines; the release step refuses a program whose digest isn't the one
//!   pinned here, before and after it signs it.
//!
//! A channel's build carries a pin, or it doesn't compile: the component is what a home runs, and a release that pins none could host nothing.

use super::component::Pin;

/// The component this build runs.
pub const PIN: Pin = Pin {
    version: "1.20260926.1",
    arm64: sha256("1491dba5e3a53e1563fd933f82d3ac43b1e4819609ece905168a3f63133baf3b"),
    x64: sha256("0041a9d8101757e86e302fe16baff3f88d297f10f644f21c406261fd18a39de3"),
    windows_x64: sha256("2dcdd43705afe36a451b6e43eb0b6b86df9a7218baf48d9d587ab11048cf386d"),
};

/// One of Cloudflare's packages a program comes from: its name, and the integrity pnpm-lock.yaml checks it by (sha512, base64).
#[derive(Debug, PartialEq, Eq)]
pub struct Package {
    pub name: &'static str,
    pub integrity: &'static str,
}

/// The Apple Silicon program's package, at the pinned version.
pub const ARM64: Package = Package {
    name: "@cloudflare/workerd-darwin-arm64",
    integrity: "sha512-oVuLXfCnr1Xu9sBMNYrEPcFZQNMcviNcacz9l+oqQiLHc5UrVp++lpKbsuWstCfh+/c39Pp37TVeaNBLA8+ReA==",
};

/// The Intel program's package, at the pinned version.
pub const X64: Package = Package {
    name: "@cloudflare/workerd-darwin-64",
    integrity: "sha512-VCIpwgJu5Dm1o+VHLclNOKIdpttEqss7oDHS5DYxgVoonM9Dxxxr1xCQvJbh6IXFuQ1DDrbm5krjte5NsTgX3Q==",
};

/// Windows' program's package (x64; Cloudflare makes none for Windows on ARM), at the pinned version.
pub const WINDOWS_X64: Package = Package {
    name: "@cloudflare/workerd-windows-64",
    integrity: "sha512-ehdL3ataKdEmlnW9oom6OZUR8n3XsTL/zl8+KGREpLi5sMSW0mek0PrF4wK9SX51f3Alnlu8tF8eKBg+mc3xFw==",
};

/// Whether a build made for `channel` (none for a developer's) may be made pinning a component or not: a channel's must pin one.
pub const fn allowed(channel: Option<&str>, pinned: bool) -> bool {
    channel.is_none() || pinned
}

// A channel's build that pins no component isn't made.
const _: () = assert!(
    allowed(crate::updates::channel::compiled(), super::component::PINNED.is_some()),
    "a channel's build pins its runtime component: set PIN in src/home/pin.rs (node tools/src/home-component.ts pin)"
);

/// A digest written as 64 lower-case hex digits, read when the app is compiled: anything else doesn't compile.
const fn sha256(hex: &str) -> [u8; 32] {
    let digits = hex.as_bytes();
    assert!(digits.len() == 64, "a SHA-256 is 64 hex digits");
    let mut digest = [0_u8; 32];
    let mut at = 0;
    while at < 32 {
        digest[at] = (nibble(digits[2 * at]) << 4) | nibble(digits[2 * at + 1]);
        at += 1;
    }
    digest
}

const fn nibble(digit: u8) -> u8 {
    match digit {
        b'0'..=b'9' => digit - b'0',
        b'a'..=b'f' => digit - b'a' + 10,
        _ => panic!("a SHA-256 is written in lower-case hex"),
    }
}

#[cfg(test)]
mod tests {
    use super::{ARM64, PIN, WINDOWS_X64, X64, allowed, sha256};
    use crate::home::component::PINNED;
    use crate::updates::channel::compiled;

    #[test]
    fn a_channel_build_refuses_a_missing_pin() {
        assert!(!allowed(Some("staging"), false), "a staging build without a pin");
        assert!(!allowed(Some("production"), false), "a production build without a pin");
        assert!(allowed(Some("staging"), true));
        assert!(allowed(None, false), "a developer's build may pin none");
        assert!(allowed(None, true));
        // Run in every channel build (`rust.sh desktop build --channel`) as well as compiled into it.
        assert!(allowed(compiled(), PINNED.is_some()));
    }

    #[test]
    fn this_build_pins_the_component_and_its_packages() {
        assert_eq!(PINNED, Some(PIN));
        let digests = [PIN.arm64, PIN.x64, PIN.windows_x64];
        for (at, digest) in digests.iter().enumerate() {
            assert!(digests[at + 1..].iter().all(|other| other != digest), "each program has its own code");
        }
        assert!(PIN.version.split('.').all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit())));
        for (package, system) in [(ARM64, "darwin-"), (X64, "darwin-"), (WINDOWS_X64, "windows-")] {
            assert!(package.name.starts_with(&format!("@cloudflare/workerd-{system}")), "{}", package.name);
            assert!(package.integrity.starts_with("sha512-") && package.integrity.ends_with("=="), "{}", package.name);
        }
    }

    #[test]
    fn a_digest_is_read_from_its_hex() {
        let digest = sha256("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");
        assert_eq!(digest, core::array::from_fn::<u8, 32, _>(|at| u8::try_from(at).unwrap_or(0)));
    }
}
