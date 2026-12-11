//! Whether this computer and this build can hold a Sylo, and what a take-in needs of the build.
//!
//! A Mac holds a Sylo only on macOS 14 or later, with its keys in the Secure Enclave (an always-on computer that holds everything keeps its
//! root key in hardware, never in software: crypto objects spec, rule 265), in a build of a release channel: one that names its channel and
//! its key (`updates::channel`), pins the runtime's component and knows where to fetch it (`component`), and was given its channel's backend
//! when it was built (`SYLO_API_URL`, as `SYLO_EDGE_URL` gives the edge), and that carries the home's bundle inside it (`agent::bundled_config`).
//! The backend and the account's environment come from the build alone, never from the page, a file or a frame. Anywhere else the window's
//! choice stays "Coming soon".
//!
//! A Windows PC asks the same of its system and its keys, in the TPM, and of its build what a Mac's asks, its bundle being the one its setup put beside the
//! app (`agent::bundled_config`): a build without one, on either, would run the fixture. A developer's build, which holds no channel at all, stands in for one when
//! it was given staging's edge and backend when it was built, and is told the program and the home's bundle it runs (`agent::told`). Only staging's: the
//! keeper's way to its backend is https alone there, so no local home could reach one, and production takes nothing unvouched.

use super::component::{self, Link};
use super::keeper::device::is_backend;
use super::take_in::native::Build;

/// The oldest system that holds a Sylo: macOS's major version.
#[cfg(target_os = "macos")]
pub const MIN_SYSTEM: u32 = 14;
/// The oldest system that holds a Sylo: Windows' build number, Windows 11's first.
#[cfg(target_os = "windows")]
pub const MIN_SYSTEM: u32 = 22_000;

/// What this computer and this build are, to decide whether to offer it. `home::facts` says these to the window's page under its own names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Facts {
    /// The system's version: on a Mac its major version, on Windows its build number.
    pub system: u32,
    /// Keys made here live in secure hardware: the Secure Enclave, or the TPM.
    pub hardware: bool,
    /// A release channel's build, with its component and its backend; on Windows a developer's that stands in for one.
    pub channel: bool,
}

impl Facts {
    /// Whether a take-in may run here.
    pub const fn supports(self) -> bool {
        self.system >= MIN_SYSTEM && self.hardware && self.channel
    }
}

/// This build's environment and backend, for a build of a release channel that pins the runtime's component, was given its backend, and carries
/// the home's bundle inside it (`agent::bundled_config`).
#[cfg(target_os = "macos")]
pub fn build(identifier: &str) -> Option<Build> {
    carrying(super::agent::bundled_config().is_some(), identifier, option_env!("SYLO_API_URL"))
}

/// A Mac's build takes a Sylo in only when it carries the home's bundle (`bundled`), as one without it would run the fixture.
#[cfg(target_os = "macos")]
fn carrying(bundled: bool, identifier: &str, backend: Option<&str>) -> Option<Build> {
    if bundled { build_of(identifier, backend) } else { None }
}

/// A release channel's build that pins the runtime's component, knows where to fetch it and was given its channel's `backend`: what it takes a Sylo in for.
#[cfg_attr(all(target_os = "windows", debug_assertions), allow(dead_code, reason = "a developer's build on a PC stands in for a channel's its own way"))]
fn build_of(identifier: &str, backend: Option<&str>) -> Option<Build> {
    let (channel, _) = crate::updates::channel::of_this_build(identifier).ok()?;
    let pin = component::PINNED?;
    Link::of_this_build(identifier, pin.version)?;
    let backend = backend?.trim().trim_end_matches('/');
    is_backend(backend, channel.name).then(|| Build { environment: String::from(channel.name), backend: String::from(backend) })
}

/// This build's environment and backend, for a developer's build that was given them and told what it runs.
#[cfg(all(target_os = "windows", debug_assertions))]
pub fn build(_identifier: &str) -> Option<Build> {
    let (program, bundle) = super::agent::told();
    given(option_env!("SYLO_EDGE_URL"), option_env!("SYLO_API_URL"), program.is_some_and(|program| program.is_file()), bundle.is_some())
}

/// This build's environment and backend, for a release channel's build of a PC's that pins the runtime's component, was given its backend, and carries the
/// home's bundle.
#[cfg(all(target_os = "windows", not(debug_assertions)))]
pub fn build(identifier: &str) -> Option<Build> {
    super::agent::bundled_config()?;
    build_of(identifier, option_env!("SYLO_API_URL"))
}

/// What a developer's build comes to: the `edge` and `backend` it was built with, and whether its program and the home's bundle are there.
#[cfg(all(target_os = "windows", debug_assertions))]
fn given(edge: Option<&str>, backend: Option<&str>, program: bool, bundle: bool) -> Option<Build> {
    const STAGING: &str = "staging";
    let edge = crate::hands::edge::parse(edge?)?;
    let backend = backend?.trim().trim_end_matches('/');
    (program && bundle && edge.env() == STAGING && is_backend(backend, STAGING))
        .then(|| Build { environment: String::from(STAGING), backend: String::from(backend) })
}

/// The system's major version, as it says it.
#[cfg(target_os = "macos")]
pub fn macos() -> u32 {
    let version = objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion();
    u32::try_from(version.majorVersion).unwrap_or(0)
}

/// Windows' build number, 0 when it can't say. `RtlGetVersion` tells the truth whatever the program's manifest says, where `GetVersionExW` answers
/// Windows 8 to a program whose manifest doesn't name a later one, as this app's doesn't.
#[cfg(target_os = "windows")]
#[allow(unsafe_code)]
pub fn windows_build() -> u32 {
    use windows::Wdk::System::SystemServices::RtlGetVersion;
    use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
    let mut version = OSVERSIONINFOW { dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32, ..OSVERSIONINFOW::default() };
    // SAFETY: a structure of the size it says, which the call fills in and doesn't keep.
    let asked = unsafe { RtlGetVersion(&raw mut version) };
    if asked.is_ok() { version.dwBuildNumber } else { 0 }
}

/// This Mac and this build's facts, for the app `identifier`.
#[cfg(target_os = "macos")]
pub fn facts(identifier: &str) -> Facts {
    Facts { system: macos(), hardware: crate::keys::macos::hardware_keys(identifier), channel: build(identifier).is_some() }
}

/// This PC's facts: `channel` true for a channel's build with all a take-in needs (`build`), or a developer's standing in for one.
#[cfg(target_os = "windows")]
pub fn facts(identifier: &str) -> Facts {
    Facts { system: windows_build(), hardware: crate::keys::cng::hardware_keys(), channel: build(identifier).is_some() }
}

#[cfg(test)]
mod tests {
    use super::{Facts, MIN_SYSTEM};

    #[test]
    fn only_a_system_new_enough_with_hardware_keys_in_a_channel_build_holds_a_sylo() {
        let yes = Facts { system: MIN_SYSTEM, hardware: true, channel: true };
        assert!(yes.supports());
        assert!(Facts { system: MIN_SYSTEM + 12, ..yes }.supports());
        assert!(!Facts { system: MIN_SYSTEM - 1, ..yes }.supports(), "too old a system");
        assert!(!Facts { hardware: false, ..yes }.supports(), "keys in software");
        assert!(!Facts { channel: false, ..yes }.supports(), "no channel");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_build_with_no_channel_or_no_backend_has_no_take_in() {
        use super::build_of;
        // The test build names a channel only where CI gives it one (staging's): with no backend it takes nothing in, nor does a build with no
        // channel or a backend that is not https.
        let channel = crate::updates::channel::of_this_build("im.sylo.desktop.staging").is_ok();
        assert_eq!(build_of("im.sylo.desktop.staging", None), None);
        if !channel {
            assert_eq!(build_of("im.sylo.desktop.staging", Some("https://api.example.com")), None);
        }
        assert_eq!(build_of("im.sylo.desktop.staging", Some("http://api.example.com")), None, "a plain-http backend, whatever the channel");
    }

    /// A Mac's build, as a PC's release build, takes a Sylo in only when it carries the home's bundle; with it, as a channel's build with its component
    /// and its backend.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_macs_build_takes_a_sylo_in_only_with_the_homes_bundle() {
        use super::{build_of, carrying};
        let backend = Some("https://api.example.com/");
        for identifier in ["im.sylo.desktop.staging", "im.sylo.desktop", "example.not-a-channel"] {
            assert_eq!(carrying(false, identifier, backend), None, "{identifier} with no bundle: it would run the fixture");
            assert_eq!(carrying(true, identifier, backend), build_of(identifier, backend), "{identifier} with the bundle");
        }
        assert_eq!(carrying(true, "im.sylo.desktop.staging", None), None, "the bundle but no backend");
        // The tests' binary is in no app, so carries no bundle, whatever channel and backend it was built with.
        assert_eq!(super::build("im.sylo.desktop.staging"), None);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_pc_says_its_build_and_its_keys_and_starts_no_take_in_without_a_backend() {
        let facts = super::facts("im.sylo.desktop.staging");
        assert!(facts.system > 7_600, "the true build, not what a program with no manifest entry is told: {}", facts.system);
        // These tests are built with no backend, as every build is but a release's and a developer's who means to take a Sylo in.
        if option_env!("SYLO_API_URL").is_none() {
            assert!(!facts.channel, "no backend, no take-in");
            assert!(!facts.supports());
        }
    }

    /// A PC's build, as a Mac's, takes a Sylo in only as a channel's with its component and its backend; a release build asks for the home's bundle beside it
    /// besides, and a developer's build is told everything its own way.
    #[cfg(target_os = "windows")]
    #[test]
    fn a_pcs_channel_build_takes_a_sylo_in_with_its_component_its_backend_and_its_bundle() {
        use super::build_of;
        let channel = crate::updates::channel::of_this_build("im.sylo.desktop.staging").is_ok();
        assert_eq!(build_of("im.sylo.desktop.staging", None), None, "no backend");
        assert_eq!(build_of("im.sylo.desktop.staging", Some("http://api.example.com")), None, "a plain-http backend");
        assert_eq!(build_of("example.not-a-channel", Some("https://api.example.com")), None, "under another identity");
        let staging = build_of("im.sylo.desktop.staging", Some("https://api.example.com/"));
        if channel {
            let staging = staging.expect("a channel's build with its pin and its backend");
            assert_eq!((staging.environment.as_str(), staging.backend.as_str()), ("staging", "https://api.example.com"));
        } else {
            assert_eq!(staging, None, "a build with no channel");
        }
        let source = include_str!("hosting.rs");
        let code = &source[..source.find("#[cfg(test)]\nmod tests").expect("the tests")];
        let release = code.find("pub fn build(identifier: &str) -> Option<Build> {\n    super::agent::bundled_config()?;").expect("a PC's release build's");
        assert!(code[..release].ends_with("#[cfg(all(target_os = \"windows\", not(debug_assertions)))]\n"), "a release build's, asking for the bundle first");
    }

    #[cfg(all(target_os = "windows", debug_assertions))]
    #[test]
    fn a_developers_build_stands_in_for_a_channel_on_staging_alone_with_all_it_needs() {
        use super::given;
        let (edge, backend) = (Some("wss://edge.staging.sylo.im/connect"), Some("https://api.example.com/"));
        let staging = given(edge, backend, true, true).expect("all of it");
        assert_eq!((staging.environment.as_str(), staging.backend.as_str()), ("staging", "https://api.example.com"));
        assert_eq!(given(None, backend, true, true), None, "no edge");
        assert_eq!(given(edge, None, true, true), None, "no backend");
        assert_eq!(given(edge, backend, false, true), None, "no program");
        assert_eq!(given(edge, backend, true, false), None, "no bundle: the fixture would answer its health check, and no Sylo could live on it");
        assert_eq!(given(Some("ws://127.0.0.1:8787/connect"), backend, true, true), None, "a local edge: its home couldn't reach a backend");
        assert_eq!(given(Some("wss://edge.sylo.im/connect"), backend, true, true), None, "production's");
        assert_eq!(given(edge, Some("http://api.example.com"), true, true), None, "a plain-http backend");
        assert_eq!(given(edge, Some("http://127.0.0.1:8080"), true, true), None, "a local backend, for a staging account");
        assert_eq!(given(edge, Some("https://api.example.com/v1"), true, true), None, "a path");
    }

    /// The window's page holds the same oldest systems (`computerHomeAvailable`).
    #[test]
    fn the_page_knows_the_oldest_system_this_holds_a_sylo_on() {
        let page = include_str!("../../../../app/src/release.ts");
        let named = if cfg!(target_os = "macos") { "COMPUTER_HOME_MIN_MACOS" } else { "COMPUTER_HOME_MIN_WINDOWS" };
        let line = page.lines().find(|line| line.contains(&format!("export const {named} = "))).expect(named);
        let number: u32 = line.split('=').nth(1).and_then(|value| value.trim().trim_end_matches(';').replace('_', "").parse().ok()).expect("a number");
        assert_eq!(number, MIN_SYSTEM);
    }
}
